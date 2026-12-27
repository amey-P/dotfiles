-- Set by the `review` shell command: the commit the branch started from.
local review_base = vim.env.REVIEW_BASE
-- Review notes shared with agents (<leader>r...), from agentctl. Skipped where that is not installed.
local review_notes = vim.fn.expand("~/.agents/skills/nvim-review")

-- Pick commits of this branch and diff them: <Tab> marks the first and last, both are included.
local function pick_range()
    -- `--first-parent` keeps the list a straight line, so any two commits make one clear range.
    local log = { "git", "log", "--first-parent", "--pretty=oneline", "--abbrev-commit" }
    local start = review_base or vim.trim(vim.system({ "git", "merge-base", "main", "HEAD" }):wait().stdout)
    local own = start .. "..HEAD"
    local count = start ~= "" and vim.system({ "git", "rev-list", "--count", own }):wait().stdout or "0"
    -- On main itself, or without a main, there is no branch to list: show recent commits.
    vim.list_extend(log, (tonumber(count) or 0) > 0 and { own } or { "-n", "200", "HEAD" })

    local actions, state = require("telescope.actions"), require("telescope.actions.state")
    local opts = { entry_maker = require("telescope.make_entry").gen_from_git_commits() }
    require("telescope.pickers").new(opts, {
        prompt_title = "Diff commits (<Tab> marks first and last)",
        finder = require("telescope.finders").new_oneshot_job(log, opts),
        previewer = require("telescope.previewers").git_commit_diff_to_parent.new(opts),
        sorter = require("telescope.config").values.generic_sorter(opts),
        attach_mappings = function(prompt)
            actions.select_default:replace(function()
                local picked = state.get_current_picker(prompt):get_multi_selection()
                if not picked[1] then picked = { state.get_selected_entry() } end
                actions.close(prompt)
                if not picked[1] then return end
                table.sort(picked, function(a, b) return a.index < b.index end) -- newest first
                vim.cmd("DiffviewClose")
                vim.cmd(("DiffviewOpen %s^...%s --imply-local"):format(picked[#picked].value, picked[1].value))
            end)
            return true
        end,
    }):find()
end

return {
    {
        "tpope/vim-fugitive",
    },
    {
        "sindrets/diffview.nvim",
        cmd = { "DiffviewOpen", "DiffviewFileHistory" },
        dependencies = {
            { dir = review_notes, main = "nvim_review", opts = {}, enabled = vim.fn.isdirectory(review_notes) == 1 },
        },
        keys = {
            {
                "<Leader>gb",
                -- `--imply-local` shows the files on disk, so they stay editable and the LSP works.
                function() vim.cmd("DiffviewOpen " .. (review_base or "main") .. "...HEAD --imply-local") end,
                desc = "Review this branch, all files",
            },
            { "<Leader>gr", pick_range, desc = "Review a range of commits" },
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
