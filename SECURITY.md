# Security policy

Saga works with people's private writing, so I take problems that could expose or
damage it seriously.

## Supported versions

Only the latest release of Saga receives fixes. If you find a problem in an older
version, please check whether it still happens in the latest release.

## Reporting a vulnerability

Please report security problems privately, not in a public issue. Use the
**Report a vulnerability** button on the **Security** tab of
[Saga's GitHub repository](https://github.com/SagaPlugin/obsidian-saga/security),
which sends the report only to me.

Helpful details include:

- your Saga, Obsidian, and operating-system versions;
- what an attacker could do, and what they would need, such as a crafted note,
  map file, CSV file, or website;
- the steps to reproduce it, using made-up content rather than your own writing.

Examples of what counts as a security problem:

- Saga reading, writing, or deleting files it should not touch, inside or outside
  the vault;
- content from a note, imported file, or online service running code or changing
  data in ways it should not;
- Saga sending data anywhere other than the connections described in
  [Privacy and external access](README.md#privacy-and-external-access).

## What happens next

I maintain Saga on my own in my spare time, so I cannot promise a response time. I will acknowledge your report when I see it, keep you informed
while I investigate, and publish a fixed release before describing the problem
publicly. With your permission, I will credit you in the changelog.

Problems in Obsidian itself, in other plugins, or in the online services the Atlas
uses should be reported to their own maintainers.
