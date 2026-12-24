# Triage a reported phishing link with n8n

Someone reports a suspicious link. This workflow checks it and writes a note for your
help desk with a verdict, a score, the main findings and a next step. Nobody has to open
the link.

## Set it up

1. In n8n, choose **Import from File** and select
   [phishing-triage.json](./phishing-triage.json).
2. [Create a free Dralvia account](https://dralvia.tech/#/signup). It includes 25 scans a
   month and needs no card.
3. [Create an API key](https://dralvia.tech/#/api-keys) with the `scan` permission.
4. Open **Scan with Dralvia** and add a **Header Auth** credential:
   - Name: `Authorization`
   - Value: `Api-Key YOUR_KEY`
   - Allowed HTTP request domains, when your n8n version shows it: `dralvia.tech`
5. Open **Reported link**, enter the link and run the workflow.

The note is the output of **Write ticket note**. Connect that step to your ticket tool or
chat to post it. To check links automatically, replace **Run by hand** with your own
trigger and set `reported` from it.

## What the note looks like

```text
Dralvia hostname check: www[.]iana[.]org
Verdict: Safe, score 4 of 100
Next step: Nothing dangerous found on this hostname. Keep reviewing: the full link was not checked.
Only the hostname was checked, not the rest of the link.
```

## Good to know

- You can enter a hostname, a whole link, or a link written as `hxxps://example[.]com`.
- Only the hostname leaves n8n. The path and query can contain tokens or personal data,
  so they stay in your workflow.
- **No verdict** means the scan did not finish or could not see the site. It is not a
  clean result.
- A wrong key, a missing permission or a used-up plan stops the workflow with a message
  that says so.
- The workflow does not save execution data. Check your own n8n settings and who can open
  the editor.
- Dralvia may visit the site. Each run uses one of your monthly scans.

Tested by running it in n8n 3.7.6.
