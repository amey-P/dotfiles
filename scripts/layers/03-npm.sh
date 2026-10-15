#!/bin/bash
# Layer 3: NPM global packages
# Installs Node.js global tools.
# Package list lives in home/.chezmoidata.yaml, not here.

set -uo pipefail

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=../lib/logger.sh
source "$SOURCE_DIR/lib/logger.sh"
# shellcheck source=../lib/detection.sh
source "$SOURCE_DIR/lib/detection.sh"
# shellcheck source=../lib/state.sh
source "$SOURCE_DIR/lib/state.sh"
# shellcheck source=../lib/packages.sh
source "$SOURCE_DIR/lib/packages.sh"

# pi plugins via `pi install`; `pi list` prints sources with their pinned version
install_pi_packages() {
    if ! command -v pi &>/dev/null; then
        PATH="$HOME/.pi/agent/bin:$PATH"
    fi
    if ! command -v pi &>/dev/null; then
        log_warn "pi not found, skipping pi packages"
        return 0
    fi

    local installed src line found
    installed="$(pi list 2>/dev/null || true)"

    # fd 3 keeps `pi install` from reading the list off stdin
    while IFS= read -r -u 3 src; do
        [[ -n "$src" ]] || continue
        found=false
        while IFS= read -r line; do
            line="${line#"${line%%[![:space:]]*}"}"
            if [[ "$line" == "$src" || "$line" == "$src@"* ]]; then
                found=true
                break
            fi
        done <<< "$installed"

        if $found; then
            log_debug "Already installed: $src"
        else
            log_info "Installing pi package: $src"
            pi install "$src" || log_warn "Failed: $src"
        fi
    done 3< <(read_list "pi_packages")
}

main() {
    log_section "Layer 3: NPM Packages"

    if ! command -v npm &>/dev/null; then
        log_warn "npm not found, skipping NPM layer"
        return 0
    fi

    step "npm-packages" || return $?

    local packages
    mapfile -t packages < <(read_list "npm_global")

    if [[ ${#packages[@]} -eq 0 ]]; then
        log_warn "No npm packages defined in $PKG_DATA_FILE"
    fi

    for pkg in "${packages[@]}"; do
        if npm list -g "$pkg" &>/dev/null; then
            log_debug "Already installed: $pkg"
        else
            log_info "Installing: $pkg"
            npm install -g "$pkg" 2>/dev/null || log_warn "Failed: $pkg"
        fi
    done

    install_pi_packages

    # Setup pi directories
    step "pi-dirs" || return $?
    mkdir -p "$HOME/.pi/agent/skills" \
             "$HOME/.pi/agent/agents" \
             "$HOME/.pi/agent/extensions" \
             "$HOME/.local/state/dotfiles"

    log_success "NPM layer complete"
}

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
    main "$@"
fi
