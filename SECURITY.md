# Security

Forecast Desk is a local demonstration with synthetic data. Anyone using the default demo can select a role. The [separate authenticated installation](docs/local-installation.md) limits access to provisioned synthetic users. Protect its local state, password files and full database backups. Use separate browser profiles; ports do not isolate cookies. Keep it on loopback and use a disposable database. Do not expose it to the internet, connect customer systems or rely on its approvals for business decisions.

## Reporting a concern

Use **Security → Advisories → Report a vulnerability** on GitHub if available. Otherwise, ask for a private contact in an issue without disclosing details. In private, include the affected commit, expected behavior, observed impact and a minimal reproduction with fictional data. Omit credentials, session files and personal information.

## For maintainers

Run untrusted contributions on disposable hosted runners with read-only permissions and no secrets. Review changes to workflows, install steps, agent instructions and dependencies before running them in a trusted environment. Keep deployment credentials and customer records out of this project and its history.
