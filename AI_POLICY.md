# AI Policy

**TL;DR: We cannot be the spam filter for the flood of sloppy AI suggestions anyone can generate these days. Filter it yourself first.** Don't paste what an AI gave you. Check its quality. Make sure you understand what you are proposing, that it is true, and that your fix actually works, before you ask a maintainer to spend time on it.

Anyone who contributes to Unyt with the help of AI tools must read and follow this policy.

## A human is responsible

We are glad for you to use AI (LLMs, coding agents, AI-assisted editors) as a tool. We do not want to deal with bots directly.

Every contribution must come from a person who:

- understands the code or text they submit and can explain it without asking the AI,
- has run it: built it, tested it at the right level (see [TESTING.md](./TESTING.md)), and checked it does what they say it does, and
- takes responsibility for its quality as if they had written every line.

Using AI to help write a change, or to reason about one, is fine. Submitting AI output you don't understand is not. Neither is relaying messages between a maintainer and an AI.

This matters more in Unyt than in most projects: it is accounting software. Integrity zome code decides what every peer accepts as valid, and a mistake there can change the network's rules or lose someone's money. Plausible-looking code that has not been checked is worse than no code.

## Disclosure

Disclose significant AI use in your pull request or issue: code, prose or commit messages that an AI generated or substantially shaped, whether by an agent, a chat assistant or an AI-assisted editor. Say which parts, briefly. Autocompletion of a few characters does not need disclosing. If in doubt, disclose.

If you include AI output in a comment, put it in a `>` quote block, say it came from an AI, and add your own comment on whether it is right and why it matters.

## Keep it short

Issues and pull request descriptions should say what the problem or change is and what a reviewer needs to know, and stop there. We will close long AI-style write-ups: redundant summaries, piles of headings and bullets, restating the diff, or background the reviewer did not ask for.

## Translation

You may use AI to translate or polish your writing if English is not your first language. Make sure the result still says what you mean, in your voice.

## Provenance and licensing

You are responsible for where everything you submit comes from. AI tools can reproduce code from their training data word for word, possibly under a license incompatible with ours. By contributing you confirm the work is yours to submit under the [Contributor License Agreement](./CLA.md) and does not infringe anyone else's rights, exactly as for code you wrote by hand.

## What gets a contribution closed

- Pointing an agent at an issue and having it open a pull request, without understanding the issue or the change, or testing the result yourself.
- A "security finding" or "bug" an AI reported that you have not reproduced.
- Having an AI answer a maintainer's questions, or post with your account, without understanding the question and the answer.

Breaking this policy will most likely get your contribution closed. Repeated or egregious violations may get you blocked from the project without further warning.

## Agents

Instructions for coding agents working in this repository are in [AGENTS.md](./AGENTS.md). Following them does not change anything above: the human who submits the work is responsible for it.

---

Adapted from Holochain's [AI Policy](https://github.com/holochain/holochain/blob/develop/AI_POLICY.md).
