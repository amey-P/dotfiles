activate() {
    source $(find $1 -regex ".*/bin/activate$")
}

if [[ -d ~/.fzf/bin && ! "$PATH" == *$HOME/.fzf/bin* ]]; then
    PATH="${PATH:+${PATH}:}$HOME/.fzf/bin"
fi

source <(fzf --zsh)
# LM Studio CLI (lms)
[[ -d "$HOME/.lmstudio/bin" ]] && export PATH="$PATH:$HOME/.lmstudio/bin"

# ~/.local/bin (herdr, Hermes Agent)
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac

# Rust / cargo (rustup)
[[ -f "$HOME/.cargo/env" ]] && source "$HOME/.cargo/env"

# ~/bin (chezmoi from the get.chezmoi.io one-liner)
[[ -d "$HOME/bin" ]] && case ":$PATH:" in *":$HOME/bin:"*) ;; *) export PATH="$HOME/bin:$PATH" ;; esac
