return {
    {
        "nvim-treesitter/nvim-treesitter",
        branch = "master",
        build = ":TSUpdate",
        main = "nvim-treesitter.configs",
        opts = {
            ensure_installed = { "elixir", "heex", "eex" }, -- Automatically install these
            highlight = {
                enable = true,                            -- This is the critical line
                additional_vim_regex_highlighting = false,
            },
        },
    },
}
