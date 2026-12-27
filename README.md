# dotfiles

Personal dotfiles managed with [chezmoi](https://www.chezmoi.io/), which also installs the packages and tools they need. Supports Linux (Debian/Ubuntu, Arch), macOS, and Termux (Android).

## Quick Start

One command on a fresh machine. It installs chezmoi, clones this repo, installs
packages and tools, and applies the configs:

```bash
sh -c "$(curl -fsLS get.chezmoi.io)" -- init --apply amey-P/dotfiles
```

- The chezmoi binary lands in `./bin/chezmoi`. Install it system-wide with
  `brew install chezmoi` (or your package manager) if you want it on `PATH`.
- Use `--ssh` after `--apply` to clone over SSH instead of HTTPS.
- Needs `curl` and `git` already present. `git` is not installed for you.
- Already have chezmoi? `chezmoi init --apply amey-P/dotfiles`.
- Later: `chezmoi update` pulls and applies; `chezmoi diff` previews changes.

## What Gets Installed

| Category | Components |
|----------|------------|
| **Shell** | Zsh, Oh My Zsh |
| **Editor** | Neovim, Emacs |
| **Tools** | herdr, Herdr app, FZF, fd, bat, ripgrep, GitUI, Yazi, zoxide, uv, wget, dua, tree-sitter |
| **Fonts** | DroidSansMono and FiraCode Nerd Fonts, EB Garamond, Source Serif 4, Libre Baskerville |
| **Agents** | pi, claude-code (programs only) |

Agent configs, skills and plugins are managed separately, in agentctl.

## Structure

`.chezmoiroot` points chezmoi at `home/`; nothing outside it is ever written to
your home directory.

```
dotfiles/
├── .chezmoiroot                 # contains "home", chezmoi's source root
└── home/                        # chezmoi source state, applied to $HOME
    ├── .chezmoidata.yaml        # ← single source of truth for package lists
    ├── .chezmoiexternal.toml    # oh-my-zsh
    ├── .chezmoiignore           # target-path exclusions (see note below)
    ├── .chezmoi.toml.tmpl       # chezmoi config (merge tool)
    ├── .chezmoiscripts/         # installs packages, tools and fonts
    ├── .chezmoitemplates/       # pkgmgr (which package manager), prelude (failure tracking)
    ├── dot_zshrc.tmpl           # ~/.zshrc (templated)
    ├── dot_vimrc, dot_emacs, dot_Xmodmap, dot_vim/
    └── dot_config/              # ~/.config
        ├── nvim/                # Neovim + lazy.nvim
        ├── zsh/                 # numbered fragments sourced by ~/.zshrc
        └── gitui/  yazi/
```

### A note on `.chezmoiignore`

Its patterns match **target** paths (`.config/nvim/plugin/`), not source-state
names (`dot_config/nvim/plugin/`). Patterns written in source form are silently
ignored and do nothing. Paths supplied by `.chezmoiexternal.toml` must not be
listed there — ignoring them prevents the external from installing at all.

### Zsh startup

The fragments in `home/dot_config/zsh/` only wire up tools that are actually
installed (cargo's `~/.cargo/env`, fzf, zoxide, herdr completions, aliases), checked at
shell startup. `02-herdr.zsh` execs into herdr for local interactive terminals only when
`HERDR_AUTOSTART=1` is set, skipping SSH, tmux, editor/IDE terminals and shells
already inside herdr.

### Reviewing a branch in Neovim

`review` opens the current branch's changes against `main` in diffview.nvim (`review dev -- src` for another base or
path). Inside Neovim, `<Space>gb` does the same and `<Space>gr` picks a range of commits.

Notes on the diff come from `home/dot_config/nvim/lua/nvim_review.lua`. The keys work once a diff has been opened:
`<Space>rc` adds a note or reply, `<Space>re` edits, `<Space>rd` deletes, `<Space>ra` hides or shows agent notes,
`<Space>rs` sends yours, `<Space>rl` lists them, and `]r` / `[r` move between them. Agents read and answer notes with
the `nvim-review` skill, which is in agentctl; without it, the notes still work on their own.

## Package Lists

`home/.chezmoidata.yaml` is the only place package lists are defined:
`packages.{apt,pacman,brew,pkg}`, `cargo_tools` and `npm_global`. Anything cargo
can install lives in `cargo_tools` only.

## Install Scripts

The scripts in `home/.chezmoiscripts/` run during `chezmoi apply`. Each reruns
only when its own content or package list changes.

| Script | Does |
|--------|------|
| `10-os-packages` | `packages.<manager>` via apt/pacman/brew/pkg |
| `15-linux-binaries` | Official Neovim, Node LTS and yazi builds into `~/.local/opt`, when the distro's are missing or too old |
| `20-rustup` | rustup (not on Termux) |
| `30-cargo-tools` | `cargo_tools` that aren't installed yet |
| `40-npm-globals` | `npm_global` |
| `50-herdr` | herdr upstream installer |
| `55-uv` | uv upstream installer, when no package provided it (not on Termux) |
| `60-herdr-app` | Herdr app upstream installer, which adds herdr-core (not on Termux) |
| `20-install-fonts` | Fonts, after the configs are written |
| `20-install-fzf` | apt only: fzf from git into `~/.fzf`, because apt's is too old for `fzf --zsh` |
| `90-setup-zsh` | `chsh` to zsh |
| `99-report` | Lists tools that failed and makes the apply exit with an error |

A tool that fails doesn't stop the others. The failure is noted in
`~/.local/state/dotfiles/failed/`, and every `chezmoi apply` tries that script
again until it succeeds.

To rerun everything: `chezmoi state delete-bucket --bucket=entryState` and
`--bucket=scriptState`, then `chezmoi apply`. Preview with
`chezmoi apply --dry-run --verbose`.

## Platform Support

| Feature | Debian/Ubuntu | Arch | macOS | Termux |
|---------|:---:|:---:|:---:|:---:|
| Package install | apt | pacman | brew | pkg |
| Rust/Cargo | Yes | Yes | Yes | No |
| Fonts | Yes | Yes | Yes | No |
| Xmodmap | Yes | Yes | No | No |

## Chezmoi Commands

After installation, use chezmoi directly for config management:

```bash
chezmoi diff              # Preview changes
chezmoi apply             # Apply all changes
chezmoi update            # Pull remote changes + apply
chezmoi edit ~/.zshrc     # Edit a config file
chezmoi cd                # Open shell in source directory (lands in home/)
chezmoi managed           # List everything chezmoi would write
```

## Machine-local Settings

`~/.zshrc` sources `~/.config.zsh` if it exists. chezmoi doesn't manage it, so
use it for per-machine secrets (API tokens, work-only PATHs) that should never
be committed.

## Adding New Configs

```bash
# Add to chezmoi management (lands under home/ automatically)
chezmoi add ~/.config/newapp/config.toml

# Add as template (for machine-specific values)
chezmoi add --template ~/.config/app/rc
```
