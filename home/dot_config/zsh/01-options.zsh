setopt correct
setopt extendedglob
setopt nocaseglob
setopt rcexpandparam
setopt nocheckjobs
setopt numericglobsort
setopt nobeep
setopt appendhistory
setopt histignorealldups
setopt autocd

setopt prompt_subst

# ~/.local/bin (herdr, Hermes Agent)
[[ -d "$HOME/.local/bin" ]] && case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac

# ~/bin (chezmoi from the get.chezmoi.io one-liner)
[[ -d "$HOME/bin" ]] && case ":$PATH:" in *":$HOME/bin:"*) ;; *) export PATH="$HOME/bin:$PATH" ;; esac

# Rust / cargo (rustup)
[[ -f "$HOME/.cargo/env" ]] && source "$HOME/.cargo/env"

# LM Studio CLI (lms)
[[ -d "$HOME/.lmstudio/bin" ]] && export PATH="$PATH:$HOME/.lmstudio/bin"

[[ -d "$HOME/.local/share/elixir-ls/release" ]] && export PATH="$HOME/.local/share/elixir-ls/release:$PATH"

HISTFILE=~/.zhistory
HISTSIZE=1000
SAVEHIST=500
WORDCHARS=${WORDCHARS//\/[&.;]}
export EDITOR=nvim
export LANG=en_US.UTF-8
export LC_CTYPE=en_US.UTF-8