# xaueshop/skills

A collection of reusable [Agent Skills](https://agentskills.io/specification) for XAUEShop operations.

## Installation

```bash
npx skills add xaueshop/skills
```

Or manually copy the desired skill folder into your agent's skills directory (`~/.claude/skills/`).

## Available Skills

| Skill | Description |
|-------|-------------|
| [xaue-router](skills/xaue-router/) | Mint and redeem XAUE tokens via the XAUERouter contract |

## First-time Setup (xaue-router)

After installation, run any router command — it will auto-create a config template on first run:

```bash
cd skills/xaue-router/scripts
npm install
node router.js balance
# → ~/.xaueshop/.env not found — created a template.
#    Edit the file and fill in the values, then retry.
```

For mainnet, only two values are needed in `~/.xaueshop/.env`:

```bash
PRIVATE_KEY=0x...
ETH_RPC_URL=https://...
```

All contract addresses default to mainnet. For testnet, add overrides — see [skills/xaue-router/README.md](skills/xaue-router/README.md).

## Creating a New Skill

1. Copy the template:

```bash
cp -r template skills/my-new-skill
```

2. Edit `skills/my-new-skill/SKILL.md` — set `name`, `description`, and instructions.

3. Install git hooks (one-time):

```bash
bash scripts/install-git-hooks.sh
```

## Publishing

```bash
# Publish one skill
./scripts/publish-clawhub.sh skills/xaue-router 1.0.0

# Publish all skills (bump patch version)
./scripts/publish-clawhub.sh --all patch

# Dry run
./scripts/publish-clawhub.sh --all minor --dry-run
```

Requires `clawhub` CLI: `npm i -g clawhub`

## Development

```bash
# Install git hooks (runs version + security checks on commit)
bash scripts/install-git-hooks.sh

# Run checks manually
bash scripts/check-skill-version.sh
bash scripts/check-no-runtime-private-key.sh

# Run skill tests
cd skills/xaue-router/scripts && npm test
```

## License

MIT
