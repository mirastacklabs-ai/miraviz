# miraviz documentation

miraviz turns observability data (metrics, logs, traces, profiles) into interactive HTML, SVG and PNG.
You give Claude an ask and a data file or a configured source. Claude writes a small JSON spec; the
deterministic `miraviz` CLI profiles the data, validates the spec and renders the charts. Claude never reads raw
data and never writes chart code.

## Start here

| Goal | Page | Time |
| --- | --- | --- |
| Build the CLI, or install the plugin after the first release | [Install](install.md) | a few min |
| First chart from a file | [Quickstart: file](quickstart-file.md) | about 2 min after install |
| First live chart from a backend | [Quickstart: live](quickstart-live.md) | about 5 min after install |

## Reference

- [Sources](sources.md): every connector, its query object and its auth options.
- [CLI](cli.md): every command, flag, exit code and the `--json` envelope.
- [Spec](spec.md): the JSON spec in one page, with links to the full reference.
- [Error codes](errors.md): every diagnostic code with its exit code.
- [Security model](security.md): what runs where, and what never leaves your machine.
- [Troubleshooting](troubleshooting.md): common failures and fixes.

## Related documents

- [Plan](../plan.md): the product spec.
- [Contracts](../contracts.md): the frozen interfaces.
- [Skill references](../../plugin/skills/visualize/references/spec-reference.md): the spec reference and
  representation rules that Claude follows.

These pages are plain Markdown, rendered by GitHub. Hosting them as a website is a release step.
