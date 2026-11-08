# Exec into herdr for local interactive terminals when HERDR_AUTOSTART=1.
if [[ -o interactive && -t 0 && -t 1 ]] \
    && (( $+commands[herdr] )) \
    && [[ -z "$HERDR_ENV" && -z "$TMUX" && -z "$SSH_CONNECTION$SSH_TTY" ]] \
    && [[ "$HERDR_AUTOSTART" == 1 ]] \
    && [[ "$TERM" != dumb && "$TERM_PROGRAM" != vscode && -z "$INSIDE_EMACS" && -z "$NVIM" ]]; then
    exec herdr
fi
