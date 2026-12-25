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

# Node from the official Linux build (15-linux-binaries), and npm globals
[[ -d "$HOME/.local/opt/node/bin" ]] && export PATH="$HOME/.local/opt/node/bin:$PATH"

# LM Studio CLI (lms)
[[ -d "$HOME/.lmstudio/bin" ]] && export PATH="$PATH:$HOME/.lmstudio/bin"

[[ -d "$HOME/.local/share/elixir-ls/release" ]] && export PATH="$HOME/.local/share/elixir-ls/release:$PATH"

HISTFILE=~/.zhistory
HISTSIZE=1000
SAVEHIST=500
WORDCHARS=${WORDCHARS//\/[&.;]}
export EDITOR=nvim
export LANG=en_US.UTF-8
# minimal Linux installs may only have C.UTF-8
if [[ $OSTYPE == linux-gnu* ]] && ! locale -a 2>/dev/null | grep -qiE '^en_US\.utf-?8$'; then
    LANG=C.UTF-8
fi
export LC_CTYPE=$LANG
