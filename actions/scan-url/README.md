# Dralvia scan URL action

Scan a URL or domain with Dralvia and fail the job when the verdict or a flag
severity is not acceptable. Runs on Linux and macOS runners.

Pin the action to a full commit SHA from this repository, not to a branch:

```yaml
- uses: Dralvia/dralvia-sdk/actions/scan-url@<full-commit-sha>
  with:
    target: example.com
    api-key: ${{ secrets.DRALVIA_API_KEY }}
    fail-on: Avoid
    fail-on-severity: high
```

| Input | Default | Meaning |
| --- | --- | --- |
| `target` | required | URL or domain to scan. |
| `api-key` | required | Workspace API key, from a repository secret. |
| `fail-on` | `Avoid` | Comma-separated verdicts that fail the job: `Safe`, `Caution`, `Avoid`. |
| `fail-on-severity` | empty | Also fail when any flag has this severity or higher: `info`, `low`, `medium`, `high`, `critical`. |
| `force-scan` | `false` | Run a fresh scan instead of reusing a recent result. |
| `output` | `dralvia-scan-result.json` | File the full JSON result is written to. |
| `sdk-version` | empty | Empty installs the SDK from the commit you pinned. Set an exact version, such as `0.3.0`, to install that release from PyPI. |

The step exits with code `3` when the result is blocked and `2` when there is no
verdict, so an outage or an unfinished scan never passes as a clean result. A temporary
failure is tried once more. The JSON file is also written for an unfinished scan. It can
contain the scanned URL and findings, so do not upload it as a public artifact.

The same check runs anywhere Python runs:

```bash
pip install dralvia-sdk==0.3.0
DRALVIA_API_KEY=... dralvia-scan-url example.com --fail-on Avoid --fail-on-severity high
```
