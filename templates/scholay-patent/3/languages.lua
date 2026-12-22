-- Scholay's paper template: mark runs of Thai and Lao script with their
-- language wherever they occur, in the text and in the notes and references
-- citeproc writes, unless the writer already marked them. LaTeX then sets
-- them in that language's font, and Word records the language on the run.
-- It runs after citeproc.
local scripts = {
  { 0x0E00, 0x0E7F, "th" },
  { 0x0E80, 0x0EFF, "lo" },
}

local function language(cp)
  for _, s in ipairs(scripts) do
    if cp >= s[1] and cp <= s[2] then return s[3] end
  end
  return nil
end

local function mark(el)
  local out, run, current = {}, {}, nil
  local any = false
  local function flush()
    if #run == 0 then return end
    local text = utf8.char(table.unpack(run))
    if current then
      any = true
      out[#out + 1] = pandoc.Span({ pandoc.Str(text) }, pandoc.Attr("", {}, { lang = current }))
    else
      out[#out + 1] = pandoc.Str(text)
    end
    run = {}
  end
  for _, cp in utf8.codes(el.text) do
    local l = language(cp)
    -- Marks and digits inside a run stay with it; anything else ends it.
    if l ~= current then
      flush()
      current = l
    end
    run[#run + 1] = cp
  end
  flush()
  if any then return out end
  return nil
end

-- A span the writer marked now holds a span marked the same way: keep one.
local function flatten(el)
  local lang = el.attributes.lang
  if not lang then return nil end
  local content = pandoc.List()
  for _, inner in ipairs(el.content) do
    if inner.t == "Span" and inner.attributes.lang == lang and inner.identifier == "" and #inner.classes == 0 then
      content:extend(inner.content)
    else
      content:insert(inner)
    end
  end
  el.content = content
  return el
end

-- Version 2. Three additions, each only where a document needs it.
-- An empty HTML anchor, as a Markdown chapter written for
-- Obsidian marks a place to link to, is that place in every format: in
-- LaTeX a label, in Word a bookmark, in HTML the same anchor.
local function anchor(el)
  if el.format ~= "html" then return nil end
  local id = el.text:match('^<span id="([^"]+)"></span>$') or el.text:match('^<a id="([^"]+)"></a>$')
  if id then return pandoc.Span({}, pandoc.Attr(id)) end
  return nil
end

-- The anchor alone in its paragraph: a paragraph of nothing would leave an empty line.
local function anchorBlock(el)
  local only = el.content[1]
  if #el.content == 1 and only.t == "Span" and only.identifier ~= "" and #only.content == 0 then return pandoc.Plain({ only }) end
  return nil
end

-- Subscript digits (K₇) have no glyph in Times New Roman: in LaTeX they are set as subscripts.
local subscripts = {}
for d = 0, 9 do subscripts[utf8.char(0x2080 + d)] = tostring(d) end
local function subscript(el)
  if not FORMAT:match("latex") then return nil end
  if not el.text:find("\226\130[\128-\137]") then return nil end
  local out, buf, sub = {}, "", ""
  for _, cp in utf8.codes(el.text) do
    local c = utf8.char(cp)
    if subscripts[c] then
      if buf ~= "" then out[#out + 1] = pandoc.Str(buf); buf = "" end
      sub = sub .. subscripts[c]
    else
      if sub ~= "" then out[#out + 1] = pandoc.Subscript({ pandoc.Str(sub) }); sub = "" end
      buf = buf .. c
    end
  end
  if sub ~= "" then out[#out + 1] = pandoc.Subscript({ pandoc.Str(sub) }) end
  if buf ~= "" then out[#out + 1] = pandoc.Str(buf) end
  return out
end

-- Captions that carry their own label ("图 3 · …", "历史表 16a · …", "Table 2: …")
-- keep it alone: in LaTeX no number is set before them. Word and HTML set none.
local function labelled(text)
  local head = text:sub(1, 40)
  return head:find("图 ?[%w]") or head:find("表 ?[%w]") or head:find("^Figure %w") or head:find("^Table %w")
end

local function captions(doc)
  if not FORMAT:match("latex") then return nil end
  local own = false
  doc.blocks:walk({
    Figure = function(f) if labelled(pandoc.utils.stringify(f.caption.long)) then own = true end end,
    Table = function(t) if labelled(pandoc.utils.stringify(t.caption.long)) then own = true end end,
  })
  if not own then return nil end
  local includes = doc.meta["header-includes"] or pandoc.MetaList({})
  if includes.t ~= "MetaList" then includes = pandoc.MetaList({ includes }) end
  includes:insert(pandoc.MetaBlocks({ pandoc.RawBlock("latex", "\\usepackage{caption}\n\\captionsetup{labelformat=empty}") }))
  doc.meta["header-includes"] = includes
  return doc
end

-- Each part of the application starts a new page: before every first-level heading but the first.
local function parts(doc)
  local out, seen = pandoc.List(), false
  for _, b in ipairs(doc.blocks) do
    if b.t == "Header" and b.level == 1 then
      if seen then
        if FORMAT:match("latex") then out:insert(pandoc.RawBlock("latex", "\\clearpage"))
        elseif FORMAT:match("docx") then out:insert(pandoc.RawBlock("openxml", '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'))
        end
      end
      seen = true
    end
    out:insert(b)
  end
  doc.blocks = out
  return doc
end

-- Bottom-up, so what a pass returns is not walked again.
return {
  { Pandoc = parts },
  { Pandoc = captions },
  { Para = anchorBlock, RawInline = anchor },
  { Str = subscript },
  { Str = mark },
  { Span = flatten },
}
