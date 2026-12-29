# omega:fields: the reader. Prints "<wrong name>\t<right name>" for each field of a file's
# text that stands under a wrong name of omega's list where a document is stored, asked for
# or judged. It walks the text token by token, so a comment and a text say nothing.
#
#   KIND         script | rules | database | indexes: what the file is
#   OMEGA_NAMES  the list, from the environment: "always|id\t<wrong>\t<right>", a row each.
#                An `id` row is wrong only with a person's id beside it
#
# A token is a "name", a "text" in quotes, or a character that stands for itself.

BEGIN {
  rows = split(ENVIRON["OMEGA_NAMES"], row, "\n")
  for (r = 1; r <= rows; r++) {
    split(row[r], cell, "\t")
    needsId[r] = cell[1] == "id"
    wrong[r] = cell[2]
    right[r] = cell[3]
  }
}

{
  size = length($0)
  i = 1
  while (i <= size) {
    if (inComment) i = pastComment(i)
    else if (type[depth] == "`") i = pastTemplate(i)
    else i = pastToken(i)
  }
}

# --- the text ---------------------------------------------------------------

function pastComment(i,   end) {
  end = index(substr($0, i), "*/")
  if (!end) return size + 1
  inComment = 0
  return i + end + 1
}

# A template is a text as long as no `${` stands in it
function pastTemplate(i,   c) {
  c = substr($0, i, 1)
  if (c == "\\") return i + 2
  if (c == "`") {
    depth--
    take(isPlain[depth + 1] ? "text" : "template", field[depth + 1])
    return i + 1
  }
  if (c == "$" && substr($0, i + 1, 1) == "{") {
    isPlain[depth] = 0
    push("$")
    prev = "("
    return i + 2
  }
  field[depth] = field[depth] c
  return i + 1
}

function pastToken(i,   c, after, end) {
  c = substr($0, i, 1)
  after = substr($0, i + 1, 1)

  if (c ~ /[ \t\r#]/) return i + 1

  if (c ~ /[A-Za-z0-9_$]/) {
    match(substr($0, i), /^[A-Za-z0-9_$]+/)
    end = i + RLENGTH
    take("name", substr($0, i, RLENGTH))
    return end
  }

  if (c == "/" && after == "/") {
    # omega's own block in a brand's database.rules.json is omega's to keep
    if ($0 ~ /OMEGA Rules \(v/) inBlock = 1
    if ($0 ~ /End OMEGA Rules/) inBlock = 0
    return size + 1
  }
  if (c == "/" && after == "*") {
    inComment = 1
    return i + 2
  }
  if (c == "/" && KIND == "script" && opensValue()) {
    end = regexEnd(i)
    if (end) {
      take("regex", "")
      return end
    }
  }

  # A rule of the Realtime Database is itself a text of the file, so its quotes end nothing
  if (c == "'" || (c == "\"" && KIND != "database")) {
    end = textEnd(i, c)
    take("text", substr($0, i + 1, end - i - 1))
    return end + 1
  }
  if (c == "`" && KIND == "script") {
    push("`")
    isPlain[depth] = 1
    return i + 1
  }

  # `ref?.set(` and `ref!.set(` are `ref.set(`
  if (c ~ /[?!]/ && after == ".") return i + 1

  take(c, "")
  return i + 1
}

function textEnd(i, quote,   end, c) {
  for (end = i + 1; end <= size; end++) {
    c = substr($0, end, 1)
    if (c == "\\") end++
    else if (c == quote) return end
  }
  return size + 1
}

# Where a regular expression ends, 0 when none does on this line
function regexEnd(i,   end, c, inClass) {
  for (end = i + 1; end <= size; end++) {
    c = substr($0, end, 1)
    if (c == "\\") end++
    else if (c == "[") inClass = 1
    else if (c == "]") inClass = 0
    else if (c == "/" && !inClass) return end + 1
  }
  return 0
}

# Whether a value may begin here, so a slash opens a regular expression and divides nothing
function opensValue() {
  if (prev == "name") return word ~ /^(return|typeof|case|in|of|void|throw|do|else|await|yield)$/
  return prev !~ /^(text|template|regex|[)\]}])$/
}

# --- the tokens -------------------------------------------------------------

function push(kind) {
  depth++
  type[depth] = kind
  callee[depth] = ""
  at[depth] = ""
  field[depth] = ""
  stores[depth] = 0
  holdsId[depth] = 0
}

# One token. `at` says how far a call or a stored object is read: its "first" text or a "key"
# comes, the text is "asked" or the key "named", its "value" runs, or the rest is a "skip".
# In a list of "names" each text is one
function take(kind, text) {
  if (kind == ")" || kind == "]" || kind == "}") {
    closeBracket(kind)
    return
  }

  if (at[depth] == "first") {
    field[depth] = text
    at[depth] = kind == "text" ? "asked" : "skip"
  } else if (kind == "," && type[depth] == "{" && at[depth] != "") {
    endField()
    at[depth] = "key"
  } else if (at[depth] == "key") {
    field[depth] = text
    isShort[depth] = kind == "name"
    at[depth] = kind == "name" || kind == "text" ? "named" : "skip"
  } else if (at[depth] == "named") {
    at[depth] = kind == ":" ? "value" : "skip"
  } else if (at[depth] == "value" || at[depth] == "asked") {
    readChoice(kind)
  }

  if (KIND != "script") judge(kind, text)

  if (kind == ",") commaId = endsInId()
  if (kind == ".") {
    owner = nameBefore()
    ownerCalled = prev == ")"
    behindRef = ownerCalled && calledBehindRef
  }
  if (kind == "name") afterDot = prev == "."
  if (kind == "name" || kind == "text") word = text

  if (kind == "(") openCall()
  if (kind == "[") openList()
  if (kind == "{") openObject()
  prev = kind
}

# The name a dot or a bracket stands behind, a call's own for one that is called
function nameBefore() {
  return prev == "name" ? word : prev == ")" ? called : ""
}

# A person's id with something to fall back on is one all the same: `uid ?? null`, `a ? uid : b`
function readChoice(kind) {
  if (kind ~ /^[?|]$/ && prev != kind) choiceId = endsInId()
  else if ((kind ~ /^[?|]$/ && choiceId) || (kind == ":" && endsInId())) holdsId[depth] = 1
  else if (kind == ",") holdsId[depth] = 0
}

function openCall(   name, isMethod) {
  name = prev == "name" ? word : ""
  isMethod = prev == "name" && afterDot
  push("(")
  callee[depth] = name
  # A push is told from a list's by the `.ref(` of the Realtime Database in its own chain
  isBehindRef[depth] = isMethod && (name == "ref" || behindRef)

  if (KIND == "script" && isMethod) {
    if (name ~ /^(where|orderBy|orderByChild)$/) at[depth] = "first"
    if (name ~ /^(set|create|add|update)$/) stores[depth] = isDocument(owner) || behindRef
    if (name == "push") stores[depth] = behindRef
  }
  if (KIND == "rules" && isMethod) {
    if (name == "get" && isData(owner, ownerCalled)) at[depth] = "first"
    if (name == "keys") isKeysOfData = isData(owner, ownerCalled)
    if (name ~ /^has(All|Only)$/ && owner == "keys" && isKeysOfData) at[depth] = "names"
  }
  if (KIND == "database" && name == "child") at[depth] = "first"

  # What stands in the brackets is a comparison of its own
  outerCompared[depth] = compared
  outerLeft[depth] = left
  outerIdFirst[depth] = isIdFirst
  compared = left = ""
  isIdFirst = 0
}

# `data['x']` reads a field too, and a list names several where a rule asks for keys or an index
function openList(   state) {
  state = at[depth] == "names" || indexes ? "names" : KIND == "rules" && isData(nameBefore(), prev == ")") ? "first" : ""
  push("[")
  at[depth] = state
  indexes = 0
}

# Whether a name is that of a document, a collection, a batch, a transaction or a writer. It is read
# word by word: the last one says so, as in `userRef`, unless the one before it is a part of a page
# or a kind of file, as in `formRef` and `pdfDoc`. Most writers write no document
function isDocument(name) {
  if (name ~ /^(t|tx|txn|trx)$/) return 1
  gsub(/[A-Z][a-z]/, "_&", name)
  name = tolower(name)
  if (name ~ /(^|[_$])(form|input|button|select|textarea|field|element|el|dom|canvas|modal|dialog|container|wrapper|scroll|timeout|interval)_ref$/) return 0
  if (name ~ /(^|[_$])(pdf|xml|html|svg|iframe)_doc$/) return 0
  return name ~ /(^|[_$])(ref|doc|(sub)?collection|batch|transaction)$/ || name ~ /^[_$]*((bulk|batch|db|firestore)_)?writer$/
}

# An object that is itself an argument of a call that stores is read by its keys
function openObject(   isStored) {
  isStored = type[depth] == "(" && stores[depth] && (prev == "(" || prev == ",")
  push("{")
  if (isStored) at[depth] = "key"
}

# A closing bracket ends the nearest one of its kind. One that nothing opened says nothing
function closeBracket(kind,   opened, to) {
  opened = kind == ")" ? "(" : kind == "]" ? "[" : "{"
  to = depth
  while (to > 0 && type[to] != opened && type[to] != "`" && !(kind == "}" && type[to] == "$")) to--
  if (to == 0 || type[to] == "`") return
  depth = to

  if (type[depth] == "$") {
    depth--
    return
  }

  if (kind == "}") {
    endField()
    endExpression()
  }
  if (kind == ")") {
    if (at[depth] == "asked" && KIND == "script") found(field[depth], holdsId[depth] || endsInId())
    settle()
    compared = outerCompared[depth]
    left = outerLeft[depth]
    isIdFirst = outerIdFirst[depth]
    isTextOfId = callee[depth] == "String" && endsInId()
    called = callee[depth]
    calledBehindRef = isBehindRef[depth]
  }
  if (kind != "}" && at[depth] == "asked" && KIND != "script") candidate(field[depth])
  depth--
  prev = kind
}

# A field of a stored object ends. One whose value is the call that deletes it is not stored
function endField() {
  if (at[depth] == "named" && isShort[depth]) found(field[depth], 0)
  if (at[depth] == "value" && !(prev == ")" && called ~ /^(delete|deleteField)$/)) found(field[depth], holdsId[depth] || endsInId())
  holdsId[depth] = 0
}

# --- the rules, whose fields are compared -----------------------------------

function judge(kind, text) {
  if (kind == "name" && KIND == "rules" && prev == "." && text != "get" && isData(owner, ownerCalled)) candidate(text)
  if (kind == "text" && KIND == "indexes" && prev == ":" && word == "fieldPath") found(text, 0)
  if (kind == "text" && KIND == "rules" && at[depth] == "names") found(text, 0)
  # The quotes of this file are characters, so a text of it is a name behind one
  if (kind == "name" && KIND == "database" && prev == "\"" && (indexes || at[depth] == "names")) {
    found(text, 0)
    indexes = 0
  }
  if (kind == "name" && text == "indexOn") indexes = 1
  if (kind == ",") indexes = 0
  if (kind == "text" && KIND == "database" && prev == "=" && equalWord == "orderByChild") {
    candidate(text)
    asked = left
  }

  if (kind == "=" && prev != "=") {
    equalWord = word
    equalId = endsInId()
  } else if (kind == "=") {
    compared = left != "" ? left : equalWord == "equalTo" ? asked : ""
    isIdFirst = equalId
  } else if (kind ~ /^[&|;,?:"{]$/) {
    endExpression()
    if (kind == "\"") asked = ""
  }
}

# Whether a rule names the data of a document so
function isData(name, isCalled) {
  return isCalled ? name ~ /^get(Existing|Incoming)Data$/ : name == "data"
}

# A field a rule reads: wrong by itself, or once a person's id is held against it
function candidate(name) {
  left = found(name, isIdFirst) ? "" : name
}

function settle() {
  if (compared != "" && endsInId() && found(compared, 1)) compared = ""
}

function endExpression() {
  settle()
  compared = ""
  left = ""
  isIdFirst = 0
}

# --- the names --------------------------------------------------------------

# Whether what was read last ends in a person's id. A rule asks for one by a call too
function endsInId(   last) {
  if (prev == ",") return commaId
  if (prev == ")" && isTextOfId) return 1
  last = prev == "name" ? word : prev == ")" && KIND != "script" ? called : ""
  return tolower(last) ~ /(uid|userid|ownerid)$/
}

# Print a field that is wrong, by the first name of its path
function found(path, isBesideId,   r) {
  if (inBlock) return 0
  for (r = 1; r <= rows; r++) {
    if (path != wrong[r] && index(path, wrong[r] ".") != 1) continue
    if (needsId[r] && !isBesideId) continue
    print wrong[r] "\t" right[r]
    return 1
  }
  return 0
}
