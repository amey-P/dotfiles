# Exec into herdr for local interactive terminals. Opt out with HERDR_AUTOSTART=0.
if [[ -o interactive && -t 0 && -t 1 ]] \
    && (( $+commands[herdr] )) \
    && [[ -z "$HERDR_ENV" && -z "$TMUX" && -z "$SSH_CONNECTION$SSH_TTY" ]] \
    && [[ "$HERDR_AUTOSTART" != 0 ]] \
    && [[ "$TERM" != dumb && "$TERM_PROGRAM" != vscode && -z "$INSIDE_EMACS" && -z "$NVIM" ]]; then
    exec herdr
fi
