#!/bin/bash

set -euo pipefail

# Change default shell to zsh if not already set. Uses sudo's cached
# credentials from the package step when available, so it doesn't prompt
# again; a failure only warns instead of aborting the apply.
if [[ "${SHELL:-}" != *"zsh"* ]]; then
    echo "Changing default shell to zsh..."
    zsh_path="$(command -v zsh)"
    if sudo -n true 2>/dev/null; then
        sudo chsh -s "$zsh_path" "$USER" || echo "warn: chsh failed; run: chsh -s $zsh_path" >&2
    else
        chsh -s "$zsh_path" || echo "warn: chsh failed; run: chsh -s $zsh_path" >&2
    fi
else
    echo "Default shell is already zsh."
fi
