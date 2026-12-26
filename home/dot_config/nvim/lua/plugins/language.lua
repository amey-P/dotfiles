local parsers = { "elixir", "heex", "eex" } -- Automatically install these

return {
    {
        "nvim-treesitter/nvim-treesitter",
        lazy = false,
        build = ":TSUpdate",
        config = function()
            local ts = require("nvim-treesitter")
            local installed = ts.get_installed("parsers")
            local missing = vim.tbl_filter(function(lang)
                return not vim.list_contains(installed, lang)
            end, parsers)

            if #missing > 0 then
                if vim.fn.executable("tree-sitter") == 1 then
                    ts.install(missing)
                else
                    vim.schedule(function()
                        vim.notify(
                            "tree-sitter CLI not found, so these parsers were not installed: "
                                .. table.concat(missing, ", ")
                                .. "\nInstall `tree-sitter-cli` 0.26.1 or later (macOS: brew install tree-sitter-cli), then restart Neovim.",
                            vim.log.levels.WARN
                        )
                    end)
                end
            end

            vim.api.nvim_create_autocmd("FileType", {
                callback = function(ev)
                    -- Fails when the language has no parser; Vim's own highlighting stays on then.
                    pcall(vim.treesitter.start, ev.buf)
                end,
            })
        end,
    },
}
