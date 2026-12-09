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

-- Bottom-up, so what a pass returns is not walked again.
return {
  { Str = mark },
  { Span = flatten },
}
