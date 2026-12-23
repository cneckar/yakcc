# Release guide

How yakcc is published to npm, and what to set up before a new package can be published.
What to check before and after a release, as boxes to tick: [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md).

## 1. What is released

One package: **`@yakcc/cli`**. It bundles the other workspace packages, so installing it gives the
whole `yakcc` command.

There is no unscoped `yakcc` package: npm refuses the name as too similar to an existing one, so
the scope is the name. `@yakcc/yakcc` is a placeholder that holds the name; it is not the CLI.
No other workspace package is published yet; see [ROADMAP.md](ROADMAP.md).

Releases use **OIDC trusted publishing**. No npm token is stored as a GitHub secret, and a manual
approval is required through the `release` GitHub Environment. The workflow first runs the ship gate
(`bench/ship-gate`) on the tagged commit, about 20 minutes; if any step fails, nothing is published.

## 2. Cutting a release

On `main`, the workflow keeps a Changesets version pull request open. Merge it to bump the
version. Then tag and push:

```bash
git tag release-<version>
```

```bash
git push origin release-<version>
```

Then:

1. Find the release run in [GitHub Actions](https://github.com/cneckar/yakcc/actions).
2. Approve the deployment (the `release` Environment gate).
3. The workflow publishes `@yakcc/cli` with a sigstore provenance attestation.

## 3. One-time per-new-publishable-package: configure trusted publisher

Before merging a PR that adds a new publishable package (any `package.json` with `"private": false` and a new `name`), the trusted publisher entry for that package name must already exist on npm. npm allows pre-configuring a trusted publisher for a package that does not yet exist -- the configuration is tied to the package name, not to whether the package has been published before.

**If you skip this step, the first publish will 404 (see Section 4).**

### Steps

1. Go to [https://www.npmjs.com/settings/yakcc/packages](https://www.npmjs.com/settings/yakcc/packages)
2. Navigate to **Trusted publishers** -> **Add new**
3. Fill in the form:

| Field | Value |
|---|---|
| Package name | The exact new package name, e.g. `yakcc`, `@yakcc/cli`, `@yakcc/contracts` |
| Repository | `cneckar/yakcc` |
| Workflow filename | `release.yml` |
| Environment | `release` |

4. Save. The entry takes effect immediately.

Repeat this for every new `name` that will be published, for example the MCP server.

## 4. Recovering from "first publish 404d"

Symptom: the release workflow run appears to succeed for `@yakcc/cli` but fails on the new package with:

```
Not Found - PUT https://registry.npmjs.org/<name>
```

This means the trusted publisher entry was missing when the publish ran. To recover:

1. Add the trusted publisher entry per Section 3.
2. Re-tag and re-push to trigger a new workflow run:
   ```bash
   git tag -f release-v<version>
   git push -f origin release-v<version>
   ```
3. Approve in the GH UI again.
4. The workflow re-runs. The already-published package (`@yakcc/cli` or whichever succeeded) will be a no-op because that version already exists on npm. The new package publishes for the first time.

No manual `npm publish` is needed; let the workflow handle it.

## 5. Promoting versions between dist-tags (manual override)

By default, the release workflow publishes with the dist-tag in the package's `publishConfig.tag`. If you want a release to land on `next` or `alpha` instead:

```bash
# After the workflow completes, override the dist-tag routing:
npm dist-tag add @yakcc/cli@<version> next
```

Alternatively, change `publishConfig.tag` in the relevant `package.json` before tagging so the workflow publishes directly to the target tag.

## 6. Provenance attestation

Every publish includes a sigstore provenance statement bound to:

- The exact GitHub Actions workflow run that published it
- The git commit SHA at the time of publish
- The `cneckar/yakcc` repository identity

Consumers can verify package provenance:

```bash
npm view @yakcc/cli provenance
# or
npm audit signatures
```

This means any package published through the release workflow is cryptographically traceable to its source commit and build environment.
