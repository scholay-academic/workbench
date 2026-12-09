-- Markdown chapters back into LaTeX, for a manuscript that is typeset in its
-- own LaTeX skeleton (core/latex-markdown.ts is the other direction). Nothing
-- is laid out here: prose is written as it stands, line for line, and raw
-- LaTeX passes through untouched. What a chapter was converted from comes
-- back the same, which is what the conversion is checked by.
--
-- The macros come from the manuscript (metadata `typesetting`): the
-- sectioning commands by level, the citation commands, the macro of each
-- language and of a note.

local stringify = pandoc.utils.stringify

local M = {
  headings = { "section", "subsection", "subsubsection", "paragraph", "subparagraph" },
  cite = "cite",
  located = "cite",
  note = nil,
  spans = {},
}

local function configure(meta)
  local t = meta.typesetting
  if not t then return end
  if t.headings then
    M.headings = {}
    for _, h in ipairs(t.headings) do M.headings[#M.headings + 1] = stringify(h) end
  end
  if t.cite then M.cite = stringify(t.cite) end
  if t.located then M.located = stringify(t.located) end
  if t.note then M.note = stringify(t.note) end
  if t.spans then
    for lang, macro in pairs(t.spans) do M.spans[lang] = stringify(macro) end
  end
end

local escapes = {
  ["\\"] = "\\textbackslash{}", ["{"] = "\\{", ["}"] = "\\}", ["%"] = "\\%", ["&"] = "\\&",
  ["#"] = "\\#", ["_"] = "\\_", ["$"] = "\\$", ["^"] = "\\^{}", ["~"] = "\\textasciitilde{}",
}

-- Text as LaTeX reads it literally. A no-break space is a tie; an em space is \quad.
local function escape(s)
  s = s:gsub("[\\{}%%&#_$^~]", escapes)
  s = s:gsub("\xC2\xA0", "~")
  s = s:gsub("\xE2\x80\x83", "\\quad ")
  return s
end

-- A `%` comment travels as an HTML comment that begins with `%`.
local function comment(text)
  local inner = text:match("^<!%-%-(%%.*)%-%->%s*$")
  return inner
end

local inlines

local function cite(el)
  local plain = true
  for _, c in ipairs(el.citations) do
    if #c.suffix > 0 or #c.prefix > 0 then plain = false end
  end
  if plain then
    local ids = {}
    for _, c in ipairs(el.citations) do ids[#ids + 1] = c.id end
    return "\\" .. M.cite .. "{" .. table.concat(ids, ",") .. "}"
  end
  local out = {}
  for _, c in ipairs(el.citations) do
    local suffix = inlines(c.suffix):gsub("^,%s*", "")
    local prefix = inlines(c.prefix):gsub("%s+$", "")
    if prefix ~= "" then
      out[#out + 1] = "\\" .. M.cite .. "[" .. prefix .. "][" .. suffix .. "]{" .. c.id .. "}"
    elseif suffix ~= "" then
      out[#out + 1] = "\\" .. M.located .. "[" .. suffix .. "]{" .. c.id .. "}"
    else
      out[#out + 1] = "\\" .. M.cite .. "{" .. c.id .. "}"
    end
  end
  return table.concat(out)
end

local inline = {
  Str = function(el) return escape(el.text) end,
  Space = function() return " " end,
  SoftBreak = function() return "\n" end,
  LineBreak = function() return "\\\\\n" end,
  Strong = function(el) return "\\textbf{" .. inlines(el.content) .. "}" end,
  Emph = function(el) return "\\emph{" .. inlines(el.content) .. "}" end,
  Underline = function(el) return "\\underline{" .. inlines(el.content) .. "}" end,
  Strikeout = function(el) return "\\sout{" .. inlines(el.content) .. "}" end,
  Superscript = function(el) return "\\textsuperscript{" .. inlines(el.content) .. "}" end,
  Subscript = function(el) return "\\textsubscript{" .. inlines(el.content) .. "}" end,
  SmallCaps = function(el) return "\\textsc{" .. inlines(el.content) .. "}" end,
  Quoted = function(el)
    local q = el.quotetype == "DoubleQuote" and { "``", "''" } or { "`", "'" }
    return q[1] .. inlines(el.content) .. q[2]
  end,
  Code = function(el) return "\\texttt{" .. escape(el.text) .. "}" end,
  Math = function(el)
    if el.mathtype == "DisplayMath" then return "\\[" .. el.text .. "\\]" end
    return "$" .. el.text .. "$"
  end,
  RawInline = function(el)
    if el.format == "latex" or el.format == "tex" then return el.text end
    if el.format == "html" then return comment(el.text) or "" end
    return ""
  end,
  Span = function(el)
    local lang = el.attributes.lang
    if lang and M.spans[lang] then return "\\" .. M.spans[lang] .. "{" .. inlines(el.content) .. "}" end
    return inlines(el.content)
  end,
  Cite = cite,
  Note = function(el)
    local parts = {}
    for _, b in ipairs(el.content) do parts[#parts + 1] = inlines(b.content or {}) end
    return "\\footnote{" .. table.concat(parts, "\n\n") .. "}"
  end,
  Link = function(el)
    local text = inlines(el.content)
    if stringify(el.content) == el.target then return "\\url{" .. el.target .. "}" end
    return "\\href{" .. el.target .. "}{" .. text .. "}"
  end,
  Image = function(el) return "\\includegraphics{" .. el.src .. "}" end,
}

inlines = function(list)
  local out = {}
  for _, el in ipairs(list) do
    local f = inline[el.t]
    out[#out + 1] = f and f(el) or escape(stringify(el))
  end
  return table.concat(out)
end

local blocks

-- What Markdown says that this writer does not set itself (a list, a table,
-- a quotation): Pandoc's own LaTeX, with citations, languages and comments
-- already written the manuscript's way.
local function fallback(el)
  local walked = el:walk({
    Cite = function(c) return pandoc.RawInline("latex", cite(c)) end,
    Span = function(s)
      local lang = s.attributes.lang
      if lang and M.spans[lang] then return pandoc.RawInline("latex", inline.Span(s)) end
    end,
    RawInline = function(r)
      if r.format == "html" then return pandoc.RawInline("latex", comment(r.text) or "") end
    end,
  })
  local text = pandoc.write(pandoc.Pandoc({ walked }), "latex", { wrap_text = "wrap-preserve" })
  return (text:gsub("%s+$", ""))
end

local block = {
  Para = function(el) return inlines(el.content) end,
  Plain = function(el) return inlines(el.content) end,
  Header = function(el)
    local name = M.headings[el.level] or M.headings[#M.headings]
    local star = el.classes:includes("unnumbered") and "*" or ""
    return "\\" .. name .. star .. "{" .. inlines(el.content) .. "}"
  end,
  RawBlock = function(el)
    if el.format == "latex" or el.format == "tex" then return el.text end
    if el.format == "html" then return comment(el.text) or "" end
    return ""
  end,
  Div = function(el)
    local inner = blocks(el.content)
    if M.note and el.classes:includes("note") then return "\\" .. M.note .. "{" .. inner .. "}" end
    return inner
  end,
}

-- A raw block that leaves a brace open takes the next block on the next
-- line, and one that begins by closing a brace follows the block before it
-- the same way: a command's argument must not gain a paragraph break.
local function leaves_open(el)
  if el.t ~= "RawBlock" or (el.format ~= "latex" and el.format ~= "tex") then return false end
  local last = el.text:match("([^\n]*)$") or ""
  last = last:gsub("\\%%", ""):gsub("%%.*$", "")
  return last:match("{%s*$") ~= nil
end
local function closes(el)
  return el.t == "RawBlock" and (el.format == "latex" or el.format == "tex") and el.text:match("^}") ~= nil
end
-- Comment lines stand directly above what they are about.
local function is_comment(el)
  return el.t == "RawBlock" and el.format == "html" and comment(el.text) ~= nil
end

blocks = function(list)
  local out = {}
  local previous = nil
  for _, el in ipairs(list) do
    local f = block[el.t]
    local text = f and f(el) or fallback(el)
    if text ~= "" then
      if #out > 0 then
        out[#out + 1] = (leaves_open(previous) or closes(el) or is_comment(previous)) and "\n" or "\n\n"
      end
      out[#out + 1] = text
      previous = el
    end
  end
  return table.concat(out)
end

function Writer(doc, opts)
  configure(doc.meta)
  return blocks(doc.blocks) .. "\n"
end
