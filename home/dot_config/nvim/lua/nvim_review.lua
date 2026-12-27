-- Review notes on a diffview.nvim diff, written by you and by agents.
-- `notes` is the only state; what you see is vim.diagnostic, redrawn from it.
--
-- Agents reach this through the `nvim-review` command, which lives in agentctl (agents/skills/nvim-review).
-- It relies on two things, so change them in both places: the path in M.socket, and M.rpc(command, args, sender).
---@class Message
---@field by "user"|"agent"
---@field body string
---@field sent? boolean      yours only: an agent has it
---@field queued? boolean    yours only: you pressed send, nobody has collected it yet
---@class Note
---@field id integer
---@field by "user"|"agent"  who started the thread
---@field path string        relative to the repo root
---@field side "old"|"new"
---@field line integer       1-based
---@field end_line integer
---@field text string        the anchored line, to find it again after edits
---@field col? integer       0-based byte range to underline, with end_col
---@field end_col? integer
---@field thread Message[]
local M, api = {}, vim.api

local notes, next_id = {}, 1 ---@type Note[]
local agent ---@type string? herdr address of the last agent that ran a command
local waiter = { id = nil, seen = 0 } -- the agent blocked in `wait`, and when it last asked

local ns = {
  user = api.nvim_create_namespace('review.user'),
  agent = api.nvim_create_namespace('review.agent'),
  pad = api.nvim_create_namespace('review.pad'),
}
local NOTE_NS = { ns.user, ns.agent }

local function warn(msg) vim.notify('review: ' .. msg, vim.log.levels.WARN) end

--- One socket per repo. In the state folder, because $TMPDIR can differ between an agent and your editor.
function M.socket(root)
  return ('%s/review-%s.sock'):format(vim.fn.stdpath('state'), vim.fn.sha256(root):sub(1, 12))
end

-- Diffview -------------------------------------------------------------------

local function view()
  local lib = package.loaded['diffview.lib']
  return lib and (lib.get_current_view() or lib.views[#lib.views])
end

local function root()
  local v = view()
  return v and v.adapter.ctx.toplevel or vim.fs.root(0, '.git') or vim.fn.getcwd()
end

--- The changed file a path names, by its new or old name.
local function entry(path)
  local v = view()
  if not (v and v.files) then return end
  for _, f in v.files:iter() do
    if f.path == path or f.oldpath == path then return f end
  end
end

--- Which file and side of the diff a buffer shows.
local function where(buf)
  local v = view()
  for key, side in pairs({ a = 'old', b = 'new' }) do
    local win = v and v.cur_layout[key]
    if win and win.file and win.file.bufnr == buf then return (v.cur_entry or win.file).path, side end
  end
  local name = api.nvim_buf_get_name(buf)
  if vim.bo[buf].buftype == '' and name ~= '' then return vim.fs.relpath(root(), vim.fs.normalize(name)), 'new' end
end

--- The lines of one side of a file, whether or not it has been opened yet.
local function read(path, side)
  local f = entry(path)
  local file = f and f.layout[side == 'old' and 'a' or 'b'].file
  if file and file.nulled then error(('%s has no %s side'):format(path, side), 0) end
  if file and file.bufnr and api.nvim_buf_is_loaded(file.bufnr) then
    return api.nvim_buf_get_lines(file.bufnr, 0, -1, false)
  end
  if file and tostring(file.rev) ~= 'LOCAL' then
    local r = vim.system({ 'git', '-C', root(), 'show', file.rev:object_name() .. ':' .. file.path }, { text = true }):wait()
    return r.code == 0 and vim.split((r.stdout:gsub('\n$', '')), '\n') or error(r.stderr, 0)
  end
  local disk = root() .. '/' .. path
  if side == 'old' and not f or vim.fn.filereadable(disk) == 0 then
    error(('%s is not in the diff%s'):format(path, side == 'new' and ' or on disk' or ''), 0)
  end
  return vim.fn.readfile(disk)
end

--- Show a line of the diff, or of a file outside it. Never moves you while you type or select.
local function go(path, side, line)
  if api.nvim_get_mode().mode ~= 'n' then return false end
  local v, f, win = view(), entry(path), nil
  if f then
    api.nvim_set_current_tabpage(v.tabpage)
    v:set_file(f, false) -- focusing here would race: it lands on the new side after we return
    local key = side == 'old' and 'a' or 'b'
    vim.wait(3000, function() -- diffview loads the file asynchronously, into a layout it reuses
      local w, file = v.cur_layout[key], f.layout[key].file
      if v.cur_entry == f and w.file == file and file.bufnr and api.nvim_win_is_valid(w.id)
        and api.nvim_win_get_buf(w.id) == file.bufnr then
        win = w.id
      end
      return win ~= nil
    end, 10)
  end
  if win then
    api.nvim_set_current_win(win)
  else
    vim.cmd('tab drop ' .. vim.fn.fnameescape(root() .. '/' .. path))
  end
  api.nvim_win_set_cursor(0, { math.max(1, math.min(line, api.nvim_buf_line_count(0))), 0 })
  vim.cmd('normal! zz')
  return true
end

-- Drawing --------------------------------------------------------------------

--- Move a note to the nearest line that still has its text. False when there is none.
local function anchor(note, lines)
  local at
  for i, l in ipairs(lines) do
    if l == note.text and (not at or math.abs(i - note.line) < math.abs(at - note.line)) then at = i end
  end
  if at then note.line, note.end_line = at, note.end_line + at - note.line end
  return at ~= nil
end

local function draw(buf)
  local path, side = where(buf)
  if not path then return end
  local lines, out = api.nvim_buf_get_lines(buf, 0, -1, false), { user = {}, agent = {} }
  for _, n in ipairs(notes) do
    if n.path == path and n.side == side then
      local found = anchor(n, lines)
      local said = vim.tbl_map(function(m) return m.by .. ': ' .. m.body end, n.thread)
      table.insert(out[n.by], {
        lnum = math.min(n.line, #lines) - 1,
        col = n.col or 0,
        end_col = n.end_col,
        source = 'review',
        user_data = n.id,
        severity = vim.diagnostic.severity[n.by == 'user' and 'INFO' or 'HINT'],
        message = (found and '' or '(outdated) ') .. table.concat(said, '\n'),
      })
    end
  end
  for by, diagnostics in pairs(out) do vim.diagnostic.set(ns[by], buf, diagnostics) end
end

--- The line on the other side of the diff that sits next to `row` on side `i`.
local function opposite(hunks, i, row)
  local to = row
  for _, h in ipairs(hunks) do -- { old start, old count, new start, new count }
    local start, count, start2, count2 = h[i * 2 - 1], h[i * 2], h[5 - i * 2], h[6 - i * 2]
    if start + math.max(count, 1) <= row then
      to = row + (start2 + math.max(count2, 1)) - (start + math.max(count, 1))
    elseif count > 0 and start <= row then
      to = math.min(start2 + row - start, start2 + math.max(count2, 1) - 1)
    end
  end
  return to
end

--- Blank lines opposite each note, so both sides of the diff stay level.
local function level()
  local layout = view() and view().cur_layout
  if not (layout and layout.a and layout.b) then return end
  local wins = { layout.a.id, layout.b.id }
  if not (api.nvim_win_is_valid(wins[1]) and api.nvim_win_is_valid(wins[2])) then return end
  local bufs = vim.tbl_map(api.nvim_win_get_buf, wins)
  local text = vim.tbl_map(function(b)
    api.nvim_buf_clear_namespace(b, ns.pad, 0, -1)
    return table.concat(api.nvim_buf_get_lines(b, 0, -1, false), '\n') .. '\n'
  end, bufs)
  local hunks, pads = vim.text.diff(text[1], text[2], { result_type = 'indices' }), {}
  for i, win in ipairs(wins) do
    local seen = {}
    for _, d in ipairs(vim.diagnostic.get(bufs[i], { namespace = NOTE_NS, enabled = true })) do
      -- lines drawn below a note count as filler above the next line, together with the diff's own
      local filler = api.nvim_win_text_height(win, { start_row = d.lnum, start_vcol = 0, end_row = d.lnum + 1 }).fill
      local height = filler - api.nvim_win_call(win, function() return vim.fn.diff_filler(d.lnum + 2) end)
      if height > 0 and not seen[d.lnum] then
        table.insert(pads, { buf = bufs[3 - i], row = opposite(hunks, i, d.lnum + 1), height = height })
      end
      seen[d.lnum] = true
    end
  end
  for _, p in ipairs(pads) do
    local blank = {}
    for k = 1, p.height do blank[k] = { { '', 'Normal' } } end
    local row = math.max(math.min(p.row, api.nvim_buf_line_count(p.buf)), 1)
    api.nvim_buf_set_extmark(p.buf, ns.pad, row - 1, 0, { virt_lines = blank })
  end
end

local function redraw()
  for _, win in ipairs(api.nvim_list_wins()) do draw(api.nvim_win_get_buf(win)) end
  level()
end

-- Notes ----------------------------------------------------------------------

local function create(note)
  note.id, note.thread, next_id = next_id, {}, next_id + 1
  table.insert(notes, note)
  return note
end

local function find(id)
  return vim.iter(notes):find(function(n) return n.id == id end) or error('no note ' .. tostring(id), 0)
end

--- Notes with a message of yours that passes `test`, and those messages.
local function yours(test)
  local found, messages = {}, {}
  for _, n in ipairs(notes) do
    local hit = vim.tbl_filter(function(m) return m.by == 'user' and test(m) end, n.thread)
    if hit[1] then
      table.insert(found, n)
      vim.list_extend(messages, hit)
    end
  end
  return found, messages
end

local function label(n)
  local last = n.thread[#n.thread]
  return ('%s:%d %s: %s'):format(n.path, n.line, last.by, (last.body:gsub('\n', ' ')))
end

--- Call `done` with the visible note under the cursor, asking which when there are several.
local function here(done)
  local at = { namespace = NOTE_NS, enabled = true, lnum = api.nvim_win_get_cursor(0)[1] - 1 }
  local found = vim.tbl_map(function(d) return find(d.user_data) end, vim.diagnostic.get(0, at))
  if #found < 2 then return done(found[1]) end
  vim.ui.select(found, { prompt = 'Which note?', format_item = label }, function(n) if n then done(n) end end)
end

-- Your keys ------------------------------------------------------------------

local function compose(text, done)
  local buf = api.nvim_create_buf(false, true)
  vim.bo[buf].filetype, vim.bo[buf].bufhidden = 'markdown', 'wipe'
  api.nvim_buf_set_lines(buf, 0, -1, false, vim.split(text, '\n'))
  local win = api.nvim_open_win(buf, true, {
    relative = 'cursor', row = 1, col = 0, width = math.min(72, vim.o.columns - 4), height = 6,
    border = 'rounded', title = ' Ctrl+S save, q cancel ',
  })
  vim.keymap.set({ 'n', 'i' }, '<C-s>', function()
    local body = vim.trim(table.concat(api.nvim_buf_get_lines(buf, 0, -1, false), '\n'))
    vim.cmd.stopinsert()
    api.nvim_win_close(win, true)
    if body ~= '' then
      done(body)
      redraw()
    end
  end, { buffer = buf })
  vim.keymap.set('n', 'q', '<cmd>close<cr>', { buffer = buf })
  if text == '' then vim.cmd.startinsert() end
end

--- New note on the line or selection. Without a selection, reply when the line already has one.
function M.comment()
  local path, side = where(api.nvim_get_current_buf())
  if not path then return warn('not a file in the diff') end
  local selecting = api.nvim_get_mode().mode:match('^[vV\22]')
  local first, last = vim.fn.line('v'), vim.fn.line('.')
  if first > last then first, last = last, first end
  local text = api.nvim_buf_get_lines(0, first - 1, first, false)[1]
  local function write(note)
    compose('', function(body)
      note = note or create({ by = 'user', path = path, side = side, line = first, end_line = last, text = text })
      table.insert(note.thread, { by = 'user', body = body, sent = false })
    end)
  end
  if not selecting then return here(write) end
  vim.cmd('normal! \27')
  write()
end

--- Edit your last message in this thread. It counts as unsent again.
function M.edit()
  here(function(note)
    local m = note and vim.iter(note.thread):rfind(function(m) return m.by == 'user' end)
    if not m then return warn('no message of yours here') end
    compose(m.body, function(body) m.body, m.sent, m.queued = body, false, nil end)
  end)
end

function M.delete()
  here(function(note)
    if not note then return warn('no note here') end
    notes = vim.tbl_filter(function(n) return n ~= note end, notes)
    redraw()
  end)
end

function M.toggle()
  vim.diagnostic.enable(not vim.diagnostic.is_enabled({ ns_id = ns.agent }), { ns_id = ns.agent })
  level()
end

function M.jump(count) vim.diagnostic.jump({ count = count, namespace = NOTE_NS }) end

function M.pick()
  vim.ui.select(notes, { prompt = 'Review notes', format_item = label }, function(n)
    if n then go(n.path, n.side, n.line) end
  end)
end

-- Sending --------------------------------------------------------------------

--- Your queued messages now belong to an agent.
local function collect()
  local found, messages = yours(function(m) return m.queued end)
  for _, m in ipairs(messages) do m.sent, m.queued = true, nil end
  if messages[1] then vim.notify(('review: sent %d to the agent'):format(#messages)) end
  return found
end

local function send_with_herdr()
  local found, messages = yours(function(m) return m.queued end)
  if not found[1] then return end -- the waiting agent took them
  if not agent then return warn('no agent is connected; the next one to run `nvim-review wait` gets your notes') end
  for _, m in ipairs(messages) do m.queued = nil end -- so a new waiter does not get them as well
  local ids = table.concat(vim.tbl_map(function(n) return n.id end, found), ', ')
  local text = ('Review notes %s are ready in Neovim. Read them with `nvim-review list` (nvim-review skill).'):format(ids)
  local function finish(r)
    for _, m in ipairs(messages) do m.sent, m.queued = r.code == 0, r.code ~= 0 or nil end
    if r.code == 0 then return vim.notify(('review: sent %d to %s'):format(#messages, agent)) end
    warn('hc send failed; the next `nvim-review wait` gets your notes. ' .. vim.trim(r.stderr or ''))
  end
  local ok, err = pcall(vim.system, { 'hc', 'send', agent, text }, { text = true }, vim.schedule_wrap(finish))
  if not ok then finish({ code = 1, stderr = err }) end
end

--- Offer unsent notes to the waiting agent, then to herdr if nobody collects them.
function M.send()
  local _, messages = yours(function(m) return not m.sent end)
  if not messages[1] then return vim.notify('review: nothing to send') end
  for _, m in ipairs(messages) do m.queued = true end
  local waiting = vim.uv.now() - waiter.seen < 2000
  vim.defer_fn(send_with_herdr, waiting and 2000 or 0)
end

-- Agent commands: nvim-review <name> '<json>' ----------------------------------

local R = {}

function R.state()
  local v, path, side = view(), where(api.nvim_get_current_buf())
  local files = {}
  if v and v.files then
    for _, f in v.files:iter() do
      table.insert(files, { path = f.path, oldpath = f.oldpath, status = f.status })
    end
  end
  return {
    root = root(), path = path, side = side, line = vim.fn.line('.'), visual_from = vim.fn.line('v'),
    mode = api.nvim_get_mode().mode, files = files,
    left = v and v.left and tostring(v.left), right = v and v.right and tostring(v.right),
  }
end

function R.list()
  collect()
  return notes
end

--- [{ path, side?, line, end_line?, col?, end_col?, body } | { reply_to, body }]. All or nothing.
function R.add(items)
  if not vim.islist(items) then items = { items } end
  local ready = vim.tbl_map(function(i)
    if type(i.body) ~= 'string' or i.body == '' then error('each note needs a body', 0) end
    if i.reply_to then return find(i.reply_to) end
    if not (type(i.path) == 'string' and type(i.line) == 'number') then error('each note needs path and line, or reply_to', 0) end
    local side = i.side or 'new'
    if side ~= 'old' and side ~= 'new' then error('side is "old" or "new"', 0) end
    local text = read(i.path, side)[i.line]
    if not text then error(('%s has no line %s on the %s side'):format(i.path, i.line, side), 0) end
    local f = entry(i.path)
    return { by = 'agent', path = f and f.path or i.path, side = side, line = i.line, end_line = i.end_line or i.line,
      text = text, col = i.col, end_col = i.end_col }
  end, items)
  local ids = {}
  for k, i in ipairs(items) do
    local note = i.reply_to and ready[k] or create(ready[k])
    table.insert(note.thread, { by = 'agent', body = i.body })
    ids[k] = note.id
  end
  redraw()
  return ids
end

--- [ids]. Threads you started stay.
function R.rm(ids)
  notes = vim.tbl_filter(function(n) return n.by == 'user' or not vim.list_contains(ids, n.id) end, notes)
  redraw()
end

--- { id } or { path, side?, line? }
R['goto'] = function(to)
  if to.id then to = find(to.id) end
  if type(to.path) ~= 'string' then error('goto needs id or path', 0) end
  read(to.path, to.side or 'new')
  return { moved = go(to.path, to.side or 'new', to.line or 1) }
end

--- { args }: what you would type after :DiffviewOpen
function R.open(to)
  if view() then vim.cmd('DiffviewClose') end
  vim.cmd('DiffviewOpen ' .. (to.args or ''))
end

--- One question from a blocked `nvim-review wait`. It asks us, so a stuck agent cannot freeze the editor.
function R.wait(ask)
  if ask.first then waiter.id = ask.id end
  if waiter.id ~= ask.id then return { notes = {} } end -- a newer waiter took over
  waiter.seen = vim.uv.now()
  local found = collect()
  if not found[1] then return {} end
  waiter.seen = 0
  return { notes = found }
end

--- Load what agents changed on disk. A modified buffer would raise a prompt, so leave it alone.
local function refresh()
  for _, b in ipairs(api.nvim_list_bufs()) do
    if api.nvim_buf_is_loaded(b) and vim.bo[b].buftype == '' and not vim.bo[b].modified then vim.cmd.checktime(b) end
  end
end

function M.rpc(name, args, from)
  local command = R[name] or error('unknown command ' .. name, 0)
  agent = from or agent
  if name ~= 'wait' then refresh() end
  return command(args) or vim.empty_dict()
end

-- Setup ----------------------------------------------------------------------

function M.setup()
  for _, id in ipairs(NOTE_NS) do
    vim.diagnostic.config({
      virtual_lines = { overflow = 'wrap' }, virtual_text = false, underline = true,
      signs = { text = { '●', '●', '●', '●' } },
      update_in_insert = true, -- else saving with Ctrl+S from insert mode drops the other side's notes
    }, id)
  end

  local group = api.nvim_create_augroup('nvim_review', {})
  api.nvim_create_autocmd('User', { group = group, pattern = 'DiffviewDiffBufWinEnter', callback = redraw })
  api.nvim_create_autocmd({ 'BufWinEnter', 'FileChangedShellPost', 'WinResized' }, { group = group, callback = redraw })
  api.nvim_create_autocmd('User', {
    group = group,
    pattern = 'DiffviewViewOpened',
    callback = function() -- agents reach the last Neovim that opened a diff in the repo
      local socket = M.socket(root())
      vim.fn.mkdir(vim.fs.dirname(socket), 'p')
      pcall(vim.fn.serverstop, socket)
      os.remove(socket)
      vim.fn.serverstart(socket)
    end,
  })

  local function map(mode, lhs, fn, desc) vim.keymap.set(mode, lhs, fn, { desc = 'Review: ' .. desc }) end
  map({ 'n', 'x' }, '<leader>rc', M.comment, 'note or reply')
  map('n', '<leader>re', M.edit, 'edit your last message')
  map('n', '<leader>rd', M.delete, 'delete thread')
  map('n', '<leader>ra', M.toggle, 'show or hide agent notes')
  map('n', '<leader>rs', M.send, 'send notes to the agent')
  map('n', '<leader>rl', M.pick, 'list notes')
  map('n', ']r', function() M.jump(1) end, 'next note')
  map('n', '[r', function() M.jump(-1) end, 'previous note')
end

return M
