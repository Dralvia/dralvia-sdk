# Publishing the integrations

For maintainers. Each listing needs someone signed in to the Dralvia account on that
platform. Publish only from `main`, after CI passes.

## GitHub Marketplace

- The root [action.yml](../action.yml) is the one that gets listed. Actions in subfolders
  are allowed and are not listed.
- The account needs two-factor authentication, and an organization owner accepts the
  Marketplace Developer Agreement once.
- Tag the release `action-v1.0.0`. Tags that start with `v` publish the Python and
  JavaScript packages, so do not use one here.
- Draft a release from that tag and tick **Publish this Action to the GitHub Marketplace**.
- Categories: **Security** and **Deployment**.
- Short description: Check your website for phishing signs after every deployment.

## n8n template library

- Submit [phishing-triage.json](./n8n/phishing-triage.json) at
  [creators.n8n.io](https://creators.n8n.io/). Check their current template rules there first.
- Export without credentials or saved data. CI checks that this file has neither.
- n8n writes the title and description from the workflow, so the first note has to say
  everything. CI checks the notes against their
  [note rules](https://github.com/n8n-io/n8n-docs/blob/main/docs/contribute/create-templates/sticky-note-guidelines.md).
- A new creator can submit one template at a time.

## Postman Public API Network

- Create a public workspace in the Dralvia team and import
  [the collection](./postman/Dralvia-Workspace.postman_collection.json).
- Send request 1 and request 2 from the Postman app with a key in your Vault. CI cannot
  check the Vault step.
- Add example responses only from `example.com`, and remove `tenant_id` from them.
- Name: Dralvia API: scan a website for phishing
