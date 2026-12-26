activate() {
    source $(find $1 -regex ".*/bin/activate$")
}

# Review a branch in Hunk; `e` opens the file in Neovim with the branch's changes marked.
#   review                    this branch against main
#   review dev -- crates/x    against dev, only that path
review() {
  local base=main fork
  if [[ $# -gt 0 && $1 != -* ]]; then base=$1; shift; fi
  fork=$(git merge-base "$base" HEAD) || return
  REVIEW_BASE=$fork EDITOR='nvim -R -n' hunk diff "$base...HEAD" "$@"
}

if [[ -d ~/.fzf/bin && ! "$PATH" == *$HOME/.fzf/bin* ]]; then
    PATH="${PATH:+${PATH}:}$HOME/.fzf/bin"
fi

(( $+commands[fzf] )) && source <(fzf --zsh)

# after oh-my-zsh (compinit) and the fzf PATH setup, so `zi` finds fzf
(( $+commands[zoxide] )) && eval "$(zoxide init zsh)"
