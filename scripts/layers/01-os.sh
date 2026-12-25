#!/bin/bash
# Layer 1: OS package manager installations
# Installs fundamental tools via the system's package manager.
# Package lists live in home/.chezmoidata.yaml, not here.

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

install_herdr() {
    command -v herdr &>/dev/null && return 0

    log_info "Installing herdr"
    curl -fsSL https://herdr.dev/install.sh | sh \
        || log_warn "herdr install failed"
}

# Herdr desktop app; its installer adds herdr-core (hc) when missing.
install_herdr_app() {
    [[ "$(detect_os)" == "termux" ]] && return 0
    command -v herdr-app &>/dev/null && return 0

    log_info "Installing the Herdr app"
    curl -fsSL https://releases.herdr.dev/app/install.sh | sh \
        || log_warn "Herdr app install failed"
}

# uv is in the brew/pacman/pkg lists; elsewhere it comes from upstream.
install_uv() {
    [[ "$(detect_os)" == "termux" ]] && return 0
    command -v uv &>/dev/null && return 0

    log_info "Installing uv"
    curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh \
        || log_warn "uv install failed"
}

main() {
    local pkg_mgr
    pkg_mgr=$(detect_package_manager)

    log_section "Layer 1: OS Packages"
    log_info "Package manager: $pkg_mgr"

    step "os-packages" || return $?

    local packages
    mapfile -t packages < <(read_list "packages.$pkg_mgr")

    if [[ ${#packages[@]} -eq 0 ]]; then
        log_warn "No package list defined for '$pkg_mgr' in $PKG_DATA_FILE"
        install_herdr
        install_herdr_app
        install_uv
        log_info "Install manually: git, curl, gcc, pkg-config, openssl, emacs, neovim, zsh, node, fzf"
        return 0
    fi

    log_info "Installing ${#packages[@]} packages"

    local sudo
    sudo=$(get_privilege_cmd)

    case "$pkg_mgr" in
        apt)
            $sudo apt update || log_warn "apt update failed"
            $sudo apt install -y "${packages[@]}"
            ;;
        pacman)
            $sudo pacman -Syu --noconfirm "${packages[@]}"
            ;;
        brew)
            HOMEBREW_NO_ASK=1 brew install "${packages[@]}"
            ;;
        pkg)
            $sudo pkg update || true
            $sudo pkg install -y "${packages[@]}"
            ;;
        *)
            log_warn "Unsupported package manager: $pkg_mgr"
            return 0
            ;;
    esac

    install_herdr
    install_herdr_app
    install_uv
}

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
    main "$@"
fi
