# Dralvia API collection for Postman

Scan a website for phishing, read your usage and test a web access rule, without writing
code.

## Set it up

1. In Postman, choose **Import** and select
   [Dralvia-Workspace.postman_collection.json](./Dralvia-Workspace.postman_collection.json).
2. [Create a free Dralvia account](https://dralvia.tech/#/signup). It includes 25 scans a
   month and needs no card.
3. [Create an API key](https://dralvia.tech/#/api-keys).
4. Open **Postman Vault**, add a secret named `dralvia-api-key` with your key as the
   value, and set its allowed domain to `dralvia.tech`.
5. Send **1. Check your key and usage**. It does not use a scan.

| Request | Key permission |
| --- | --- |
| 1. Check your key and usage | `usage:read`, on every key |
| 2. Scan a website | `scan`, on every key unless you removed it |
| 3. Test a web access rule | `swg`, only when you choose it for the key |

## Good to know

- Your key stays in your own Vault. The collection only refers to it by name.
- A scan uses one of your monthly scans and Dralvia may visit the site. Replace
  `example.com` with a public site you may test.
- When the verdict is `unknown`, a check did not finish. That is not a clean result.
- Do not save real responses to a public workspace.
- To run the collection with Newman or the Postman CLI, replace the Vault reference with
  a variable you pass in. They cannot read your local Vault.

Permissions and errors: [API access](https://dralvia.tech/docs/api/access) and
[API keys](https://dralvia.tech/docs/api/api-keys).
