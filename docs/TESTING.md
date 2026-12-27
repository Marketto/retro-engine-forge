# Testing in game

Rule R17: a commit is proposed only after the scene of the bug has been played before and after the commit.

## Test driver

Game engines rarely have a scripting hook for tests, so each engine gets a small **test driver**: code that reads a
script from an environment variable (`DRIVER_ENV` in `forge.conf`) and, once per frame, injects input and logs state.
It lives in **one commit on its own branch** (`TEST_BRANCH`), is never proposed upstream and is applied with
`git cherry-pick -n` on top of the commit under test. How to write one: [`../driver/README.md`](../driver/README.md).

What the driver logs is what the case checks: when a fix changes something the driver cannot see (pointer, held item,
sound frequency, balloon text), **extend the driver**, do not leave the case manual.

## Cases

A case (`templates/case.txt`) is a driver script plus `#@` lines: `subject` (which commit titles it tests),
`before`/`after` checks (`grep`, `nogrep`, `exit`, `sh`), `timeout`, `env`, `prepare`. A good case **fails on the parent and
passes on the commit**: a case that passes on both proves nothing.

`#@ prepare <command>` runs in the case folder before the game, on each side: copy a save that the game itself wrote,
write a config file. It gets `$CASE_DIR`, `$GAME` and `$BIN`; output in `prepare.out`. If it fails the game does not
start: the case is `FAILED` and nothing goes in the register.

## Regression cases (R32)

A case with `#@ regression` (and no `subject`) runs on **every** commit tested. Its `#@ check` lines (both sides) must
pass before and after with the **same driver state** (`AutoTest:` lines): otherwise `REGRESSION` (broken by the commit),
`CHANGED` (different) or `BROKEN-CASE` (fails on both sides: the case is wrong). Write
one for each scene, in every game of the engine, that runs through the code your fixes touch. A `CHANGED` is accepted
only when the original's assembly explains it (in the card); `STATE_LINES` and `STATE_IGNORE` in `forge.conf` choose the driver lines compared and
remove run-dependent parts (poll counts, timings); `#@ nocompare` skips the comparison for scenes that are not
deterministic. `forge ready` refuses a commit with no regression cases.

## Running

```bash
forge test <branch|range|commit> [case...]   # build commit and parent with the driver, run the cases
forge play <commit>                          # build a commit without the driver, for manual play
```

`forge` stands for `node <toolkit>/tools/cli.mjs` or `npx -y github:Marketto/retro-engine-forge`. Builds use
`CONFIGURE`, `BUILD`, `BINARY` and the game runs with `RUN` from `forge.conf`; they are cached per driver version and
commit in `$WORK/bin/`. Results: `$OUT/<hash>/{before,after}/<case>/` and `$OUT/summary.txt`.

The game runs without a window (SDL dummy video driver): copy a test config into `$CASE_DIR` with `RUN_FILES`
(software renderer, no startup dialogs, no autosave: a dialog the driver does not expect blocks the run) and point
`RUN` to it. On Linux, if your engine needs a display, run
under `xvfb-run` or set `DISPLAY`.

`TEST_JOBS` (`forge.conf`, or `TEST_JOBS=4 forge test ...`) plays that many cases of a commit at the same time; one case is
its before and its after, one after the other. Output, summary and register keep the order of the cases. The default is 1:
raise it only if each run writes nothing outside `$CASE_DIR` (saves, config, recordings; `xvfb-run -a`), and leave it at 1
for cases that depend on timing.

## Register (R34)

`forge test` writes every result in `proofs.tsv` (`PROOFS`), one row per change, case and game version. A row follows the
change through a rebase or a new message (patch-id). Results that need a human are not written by it: a `#@ manual` case
once played, or a `CHANGED` explained by the assembly:

```bash
forge proofs record <commit> --case <name> --before failed --after ok --note "played by hand: the lamp stays lit"
forge proofs coverage main..my-fixes-1 --versions "Game A DOS,Game A Amiga,Game B DOS"
```

For a fix, `--before failed` means that the bug was **seen** on the parent. `forge.conf` describes one game version: test
the others from their own work folder with the same `PROOFS`, or record them with `--version`. Writers take turns with
`proofs.tsv.lock`; a lock left by a process that no longer exists is removed.

## The whole series (R37)

Before sending, play the tip of the branch from beginning to end on every version. The most useful form is one walkthrough
per game that the driver performs with real clicks, checking the state after each step, from a new game or from the start
of a chapter: never from inventories, flags or saves built by hand, which reach situations the real game does not.
Vary what a straight walkthrough misses: save and load in the middle of a scene, a click on an exit while walking,
minigames lost on purpose.

## Memory

| Tool | When |
|---|---|
| Sanitizers (`-fsanitize=address`, `undefined`, `leak`) | first choice: fast enough for whole scenes and regression cases; need their own build |
| valgrind memcheck | values never initialized (address and leak sanitizers do not see them), a program that cannot be rebuilt, a second opinion. Very slow: short scenes, wide `#@ timeout` |

Never both in the same run. For valgrind build with symbols and low optimization (`-g -O1`), without sanitizers. A typical
session: start, a few room changes, save, load, **normal exit** from the menu.

```bash
valgrind --leak-check=full --track-origins=yes --show-leak-kinds=definite,indirect --errors-for-leak-kinds=definite \
  --log-file=valgrind.log <game command>
forge measure valgrind valgrind.log      # exit 1 = errors or memory lost, 2 = no final summary: the run was killed
```

In a case: put valgrind in `RUN` and add `#@ check exit 0` and `#@ after sh forge measure valgrind valgrind.log`.

Without installing it: download the distribution's packages (`apt-get download valgrind libc6-dbg`), extract them in a
folder (`dpkg-deb -x <package> <folder>`), then `export VALGRIND_LIB=<folder>/usr/libexec/valgrind` and add
`--extra-debuginfo-path=<folder>/usr/lib/debug` for the symbols of the C library, whose version must be the installed one.

False alarms seen; explain each one before hiding it, never suppress blindly:
- `Mismatched free() / delete`: the program defines its own `new`/`delete` and valgrind sees only one of the two. Verify
  that in the code, then `--show-mismatched-frees=no`.
- `possibly lost` in the system's audio libraries: reported apart by `forge measure`, it does not fail. Read the
  stacks: one that goes through the engine must be explained too.

## Hard cases

| Problem | Way to test |
|---|---|
| Uninitialized member | `#@ env MallocPreScribble=1` (macOS) or another fill pattern, so "before" shows garbage |
| Timing / speed | measure frames per second of a walk or loop with the driver; compare with the original in an emulator |
| Load/save | `save` in the scene, restart, `load` from the menu, check the state line |
| No scene in the data shows it | drive the engine into that state with the debug console or the driver; if impossible, the fix is not proposed |
| Sound, music, volume | `#@ env SDL_AUDIODRIVER=disk` and `SDL_DISKAUDIOFILE`, then `forge measure audio <file>` at volume zero, middle and full: silent music and an option with no effect both give a single number |
| Memory never freed | build with `-fsanitize=leak`, a short session with room changes, **normal exit**, `forge measure leaks run.log`; a killed process prints no report, and no report is not "no leaks". Or valgrind ("Memory" above) |
| State left from a previous game | play the scene, return to the launcher, start again **in the same process**, play it again |
| Busy machine | repeat a timing-dependent failure before blaming the commit |
