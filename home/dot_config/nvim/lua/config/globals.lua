-- General Configuration
vim.opt.guifont = "Fira Code:h9"				-- Font for gui client
vim.opt.number = true
vim.opt.relativenumber = true
vim.opt.autoindent = true
vim.opt.showbreak = "↳"
vim.opt.smartcase = true
vim.opt.expandtab = true
vim.opt.tabstop = 4
vim.opt.shiftwidth = 4
vim.g.colorcolumn = "81"
vim.g.mapleader = " "
vim.g.maplocalleader = "\\"
vim.opt.completeopt = {'menu', 'menuone', 'noselect'}		-- Autocompletion Configuration

-- Folding
vim.opt.foldenable = false
vim.api.nvim_create_autocmd({"BufEnter", "BufWinEnter"}, {
  pattern = "*", -- Adjust the pattern if needed
  callback = function()
    if vim.wo.diff then return end -- a diff has its own folds; replacing them puts its sides out of step
    vim.cmd("setlocal foldmethod=expr foldexpr=v:lua.vim.treesitter.foldexpr()")
  end
})
