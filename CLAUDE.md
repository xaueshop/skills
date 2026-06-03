# CLAUDE.md

## Conventions

- All code, comments, and git commit messages must be in English
- Follow the [Agent Skills specification](https://agentskills.io/specification)
- SKILL.md must stay under 500 lines; move detailed flows to `references/`
- Runtime config goes under `~/.xaueshop/`, never inside the skill directory
- Private key must come from `PRIVATE_KEY` env var or `key_env`/`key_file` parameters — never hardcoded
