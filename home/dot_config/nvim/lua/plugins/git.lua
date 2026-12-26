-- Set by the `review` shell command: the commit the branch started from.
local review_base = vim.env.REVIEW_BASE

return {
    {
        "tpope/vim-fugitive",
    },
    {
        "sindrets/diffview.nvim",
        cmd = { "DiffviewOpen", "DiffviewFileHistory" },
        keys = {
            {
                "<Leader>gb",
                -- `--imply-local` shows the files on disk, so they stay editable and the LSP works.
                function() vim.cmd("DiffviewOpen " .. (review_base or "main") .. "...HEAD --imply-local") end,
                desc = "Review this branch, all files",
            },
        },
        opts = {},
    },
    {
        "lewis6991/gitsigns.nvim",
        opts = {
            current_line_blame = true,
            base = review_base,
            linehl = review_base ~= nil,
            word_diff = review_base ~= nil,
            on_attach = function(buf)
                local gs = require("gitsigns")
                local function map(key, action, desc)
                    vim.keymap.set("n", key, action, { buffer = buf, desc = desc })
                end
                -- In a side-by-side view, keep Neovim's own ]c and [c.
                local function jump(key, direction)
                    return function()
                        if vim.wo.diff then
                            vim.cmd.normal({ key, bang = true })
                        else
                            gs.nav_hunk(direction)
                        end
                    end
                end
                map("]c", jump("]c", "next"), "Next change")
                map("[c", jump("[c", "prev"), "Previous change")
                map("<Leader>gp", gs.preview_hunk_inline, "Show what this change replaced")
                map("<Leader>gd", function() gs.diffthis(review_base) end, "Whole file, side by side")
            end,
        },
    },
}
