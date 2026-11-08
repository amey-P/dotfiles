activate() {
    source $(find $1 -regex ".*/bin/activate$")
}

if [[ -d ~/.fzf/bin && ! "$PATH" == *$HOME/.fzf/bin* ]]; then
    PATH="${PATH:+${PATH}:}$HOME/.fzf/bin"
fi

(( $+commands[fzf] )) && source <(fzf --zsh)

# after oh-my-zsh (compinit) and the fzf PATH setup, so `zi` finds fzf
(( $+commands[zoxide] )) && eval "$(zoxide init zsh)"
