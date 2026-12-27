#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# test-commits.sh <branch|range|commit> [case...]
# Tests commits in game, before and after: builds each commit and its parent with the test driver
# ($TEST_BRANCH cherry-picked), runs the cases and checks the "#@ before|after" lines of each case.
# Without case names: the cases whose "#@ subject <regex>" matches the commit title.
#   test-commits.sh myengine-fixes-1          # every commit of main..myengine-fixes-1
#   test-commits.sh 1a2b3c4d scroll-left      # one commit, one case
# Cases with "#@ regression" run on EVERY commit and must give the same result and driver state before and after (R32).
# $TEST_JOBS (forge.conf or environment, default 1): cases of a commit played at the same time, each with its before and
# after; the output keeps the order of the cases.
# Results: $OUT/<hash>/{before,after}/<case>/, $OUT/<hash>/result.txt and $OUT/summary.txt.
# A case with "#@ manual" is NOT tested until its manual part has been played (rule R17).
set -u
export FORGE_CONF=${FORGE_CONF:-$PWD/forge.conf}
jobs=${TEST_JOBS:-}
. "$(dirname "$0")/forge-lib.sh"
TEST_JOBS=${jobs:-${TEST_JOBS:-1}}
[[ $TEST_JOBS =~ ^[1-9][0-9]*$ ]] || { echo "TEST_JOBS=$TEST_JOBS: use a number from 1" >&2; exit 1; }
WT=$WORK/wt-test
BUILDDIR=$WORK/build-test
DRIVER=$(git -C "$UP" rev-parse --short=8 "$TEST_BRANCH" 2>/dev/null) || { echo "branch $TEST_BRANCH missing" >&2; exit 1; }
BIN=$WORK/bin/$DRIVER
[ $# -ge 1 ] || { sed -n 3,12p "$0"; exit 1; }
SEL=$1; shift
if git -C "$UP" show-ref -q --verify "refs/heads/$SEL"; then COMMITS=$(git -C "$UP" rev-list --reverse "$MAIN_BRANCH..$SEL")
elif [[ $SEL == *..* ]]; then COMMITS=$(git -C "$UP" rev-list --reverse "$SEL")
else COMMITS=$(git -C "$UP" rev-parse --verify "$SEL^{commit}") || exit 1; fi
[ -n "$COMMITS" ] || { echo "no commits in $SEL"; exit 1; }
warn_stale_main
prepare_wt "$WT" || exit 1

# binary <commit>: the binary of that commit with the driver (cached per driver version)
binary() {
	local c=$1
	if [ ! -x "$BIN/$c/app" ]; then
		echo "  build $(git -C "$UP" log -1 --format='%h %s' "$c")" >&2
		checkout_at "$WT" "$BUILDDIR" "$c" test && build "$WT" "$BUILDDIR" "$c" || return 1
		mkdir -p "$BIN/$c" && cp "$BUILDDIR/${BINARY:?BINARY missing in forge.conf}" "$BIN/$c/app"
	fi
	echo "$BIN/$c/app"
}

# check <case> <before|after> <dir>: lines "#@ <side> ..." and "#@ check ..." (both sides): grep / nogrep (case-insensitive ERE on run.log), exit <code>, sh <command>
check() {
	local case=$1 side=$2 dir=$3 res=OK line kind arg code
	code=$(sed -n 's/^exit=//p' "$dir/result.txt")
	[ "$code" != prepare-failed ] || { res=FAILED; echo "    $side: prepare failed, not played"; }
	while IFS= read -r line; do
		kind=${line%% *}; arg=${line#* }
		case $kind in
		grep) grep -Eiq -- "$arg" "$dir/run.log" || { res=FAILED; echo "    $side: missing /$arg/"; } ;;
		nogrep) ! grep -Eiq -- "$arg" "$dir/run.log" || { res=FAILED; echo "    $side: found /$arg/"; } ;;
		exit) [ "$code" = "$arg" ] || { res=FAILED; echo "    $side: exit $code instead of $arg"; } ;;
		sh) ( cd "$dir" && bash -c "$arg" ) >> "$dir/sh.out" 2>&1 || { res=FAILED; echo "    $side: sh failed: $arg"; } ;;
		esac
	done < <(sed -n -e "s/^#@ $side //p" -e "s/^#@ check //p" "$case")
	echo "$res" > "$dir/check.txt"
}

# run_both <case> <short> <before-bin> <after-bin>: both sides, results in $OUT/<short>/{before,after}/<case>
run_both() {
	local case=$1 short=$2 name side b dir to
	name=$(basename "$case" .txt); to=$(sed -n 's/^#@ timeout //p' "$case")
	for side in before after; do
		b=$3; [ $side = after ] && b=$4
		dir="${OUT:?}/${short:?}/${side:?}/${name:?}"
		rm -rf "$dir"
		"$FORGE_TOOLS/run-case.sh" "$case" "$dir" "$b" "${to:-240}"
		check "$case" $side "$dir"
	done
}

# run_cases <report-function> <case...>: plays the cases of the current commit, up to $TEST_JOBS at a time, and reports
# them in order. A case named twice is never played twice at once: both use the same folder.
RUNNING=()
run_cases() {
	local report=$1 i k next=0 log; shift
	local list=("$@") pids=()
	for ((i = 0; i < $#; i++)); do
		while ((next < $# && next < i + TEST_JOBS)); do
			for ((k = i; k < next; k++)); do [ "${list[k]}" != "${list[next]}" ] || break 2; done
			log=$OUT/$short/.case-$next
			{ [ ! -f "${list[next]}" ] || run_both "${list[next]}" "$short" "$before" "$after"; } > "$log.out" 2> "$log.err" &
			pids[next]=$!; RUNNING=("${pids[@]:i}"); next=$((next + 1))
		done
		wait "${pids[i]}"
		log=$OUT/$short/.case-$i
		cat "$log.out"; cat "$log.err" >&2; rm -f "$log.out" "$log.err"
		$report "${list[i]}"
	done
	RUNNING=()
}
# an interrupted script does not leave games running
kill_tree() { local p; for p in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$p"; done; kill -KILL "$1" 2>/dev/null; }
interrupted() { local p; for p in ${RUNNING[@]+"${RUNNING[@]}"}; do kill_tree "$p"; done; exit 130; }
trap interrupted INT TERM HUP

# not_played <short> <name>: a side whose "#@ prepare" failed did not run: no proof of anything
not_played() { grep -q '^exit=prepare-failed' "$OUT/$1/before/$2/result.txt" "$OUT/$1/after/$2/result.txt"; }

# same_state <short> <name>: the driver's state lines ($STATE_LINES) are identical before and after, once the
# run-dependent parts ($STATE_IGNORE, a sed -E expression: poll counts, timings) are removed
state_of() { grep -aE "${STATE_LINES:-^AutoTest:}" "$1" | sed -E "${STATE_IGNORE:-s/[0-9]+ ?(polls?|ms|frames?)//g}"; }
same_state() {
	diff -q <(state_of "$OUT/$1/before/$2/run.log") <(state_of "$OUT/$1/after/$2/run.log") >/dev/null
}

# proof <commit> <case> <kind> <before> <after>: a row in the register (R34). A case still to be played by hand is no proof.
proof() {
	node "$FORGE_TOOLS/proofs.mjs" record "$1" --case "$2" --kind "$3" --before "$4" --after "$5" >/dev/null ||
		echo "    note: result not written in the register" >&2
}

# the fix: must fail its "before" checks on the parent and pass its "after" checks on the commit
report_fix() {
	local case=$1 name rb ra res
	name=$(basename "$case" .txt)
	[ -f "$case" ] || { echo "case $name missing"; return; }
	rb=$(cat "$OUT/$short/before/$name/check.txt"); ra=$(cat "$OUT/$short/after/$name/check.txt")
	res=FAILED; [ "$rb $ra" = "OK OK" ] && res=OK
	grep -q '^#@ manual' "$case" && res="$res+MANUAL-PENDING"
	# "before OK" = its checks passed = the bug was seen on the parent
	[[ $res == *MANUAL* ]] || not_played "$short" "$name" || proof "$c" "$name" fix "$([ "$rb" = OK ] && echo failed || echo ok)" "$([ "$ra" = OK ] && echo ok || echo failed)"
	echo "fix $name $rb $ra $res" >> "$OUT/$short/result.txt"
	printf '%-9s %-40.40s %-26s %-7s %-7s %s\n' "$short" "$title" "$name" "$rb" "$ra" "$res" | tee -a "$SUM"
}

# regressions (R32): same checks and same driver state before and after
report_regression() {
	local case=$1 name rb ra res
	name=$(basename "$case" .txt)
	rb=$(cat "$OUT/$short/before/$name/check.txt"); ra=$(cat "$OUT/$short/after/$name/check.txt")
	res=OK
	if [ "$rb" != OK ] && [ "$ra" != OK ]; then res=BROKEN-CASE
	elif [ "$ra" != OK ]; then res=REGRESSION
	elif [ "$rb" != OK ]; then res=CHANGED; fi
	[ $res = OK ] && ! grep -q '^#@ nocompare' "$case" && ! same_state "$short" "$name" && res=CHANGED
	# CHANGED is not a proof until the assembly explains it: then the human records it with a note
	[ $res = CHANGED ] || not_played "$short" "$name" || proof "$c" "$name" regression "$([ "$rb" = OK ] && echo ok || echo failed)" "$([ "$ra" = OK ] && echo ok || echo failed)"
	echo "regression $name $rb $ra $res" >> "$OUT/$short/result.txt"
	printf '%-9s %-40.40s %-26s %-7s %-7s %s\n' "$short" "$title" "[r] $name" "$rb" "$ra" "$res" | tee -a "$SUM"
}

SUM=$OUT/summary.txt
mkdir -p "$OUT"
REGRESSIONS=()
for f in "$CASES"/*.txt; do grep -q '^#@ regression' "$f" && REGRESSIONS+=("$f"); done
echo "# $(date '+%Y-%m-%d %H:%M') test-commits.sh $SEL $* (${#REGRESSIONS[@]} regression cases)" >> "$SUM"
printf '%-9s %-40s %-26s %-7s %-7s %s\n' commit title case before after result | tee -a "$SUM"
for c in $COMMITS; do
	short=$(git -C "$UP" rev-parse --short=8 "$c")
	title=$(git -C "$UP" log -1 --format=%s "$c" | sed -E 's/^DRAFT //; s/^[A-Za-z0-9_-]+: ([A-Za-z0-9_-]+: )?//')
	cases=()
	if [ $# -gt 0 ]; then
		for n in "$@"; do cases+=("$CASES/${n%.txt}.txt"); done
	else
		for f in "$CASES"/*.txt; do
			grep -q '^#@ regression' "$f" && continue
			re=$(sed -n 's/^#@ subject //p' "$f")
			[ -n "$re" ] && echo "$title" | grep -Eiq -- "$re" && cases+=("$f")
		done
	fi
	mkdir -p "$OUT/$short"
	: > "$OUT/$short/result.txt"
	if [ ${#cases[@]} -eq 0 ]; then
		printf '%-9s %-40.40s %-26s %-7s %-7s %s\n' "$short" "$title" - - - "NO CASE: not tested" | tee -a "$SUM"
		echo "fix - - - NO-CASE" >> "$OUT/$short/result.txt"
		continue
	fi
	after=$(binary "$c") || { echo "$short: build failed" | tee -a "$SUM"; continue; }
	before=$(binary "$(git -C "$UP" rev-parse "$c~1")") || { echo "$short~1: build failed" | tee -a "$SUM"; continue; }
	run_cases report_fix "${cases[@]}"
	[ ${#REGRESSIONS[@]} -eq 0 ] || run_cases report_regression "${REGRESSIONS[@]}"
	[ ${#REGRESSIONS[@]} -gt 0 ] || echo "regression - - - NONE" >> "$OUT/$short/result.txt"
done
echo "CHANGED = checks or driver state differ before/after: explain it with the assembly or treat it as a regression (R32). BROKEN-CASE = fails on both sides: fix the case." | tee -a "$SUM"
exit 0
