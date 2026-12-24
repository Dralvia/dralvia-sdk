# Dralvia Public Domain Check

Check your website for phishing signs after every deployment, and fail the job when
the verdict is dangerous. The action has no dependencies. It sends only the hostname
to Dralvia and never reads your repository.

To check a full URL, set a finding severity or keep a JSON report, use the
[URL scan action](../scan-url/README.md).

## Try it without an account

```yaml
- uses: Dralvia/dralvia-sdk@<full-commit-sha>
  with:
    mode: demo
    domain: example.com
```

The demo prints a made-up **Caution** result with score 42. It sends nothing and
assesses nothing.

## Check your own site

1. [Create a free account](https://dralvia.tech/#/signup). It includes 25 scans a month
   and needs no card.
2. [Create an API key](https://dralvia.tech/#/api-keys) with the `scan` permission.
3. In your repository, open **Settings, Secrets and variables, Actions** and save the
   key as `DRALVIA_API_KEY`.
4. Add the workflow:

```yaml
name: Check the deployed site
on: workflow_dispatch
permissions: {}
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - id: dralvia
        uses: Dralvia/dralvia-sdk@<full-commit-sha>
        with:
          domain: www.example.com
          api-key: ${{ secrets.DRALVIA_API_KEY }}
```

Replace `www.example.com` with a site you control. Run it by hand once, then move the
step after your deployment. Pin a full commit SHA, so the code you reviewed is the code
that runs.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `domain` | required | One public hostname, without a scheme, port, path or query. |
| `api-key` | required for live checks | Workspace API key with the `scan` permission. |
| `fail-on` | `avoid` | `avoid` fails on Avoid. `caution` fails on Caution and Avoid. |
| `mode` | `live` | `live` for a real check, `demo` for the offline example. |

## Outputs

| Output | Description |
| --- | --- |
| `verdict` | `Safe`, `Caution` or `Avoid`. Empty when there is no verdict. |
| `score` | Risk score from 0 to 100. |
| `cached` | `true` when the answer is a recent saved result instead of a new scan. |
| `mode` | `live` or `demo`. |

## When the job fails

| Exit code | Meaning |
| --- | --- |
| `3` | The verdict reached your `fail-on` setting. |
| `1` | There is no verdict: a wrong key, a plan limit, a network problem, or a scan that did not finish. The message says which. |

An unfinished scan never passes as a clean result. A temporary failure is tried once
more, which can use a second scan from your plan.

## Good to know

- Dralvia may visit the site and follow its redirects.
- Only the hostname is checked. A problem on one page can be missed.
- A saved result can be older than your deployment. The `cached` output tells you. The
  URL scan action can ask for a new scan with `force-scan`.
- A Safe verdict is not proof that a site is safe.
- Pull requests from forks do not receive secrets, so run live checks after a merge or
  deployment. Do not use `pull_request_target` to work around this.
- The verdict appears in the job log and summary, which are public in public repositories.
