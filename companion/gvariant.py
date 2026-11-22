"""Parser for the GVariant text format emitted by `gdbus call`."""


class _Parser:
    _TYPE_WORDS = {
        "uint64", "int64", "uint32", "int32", "uint16", "int16", "uint8",
        "byte", "double", "float", "handle", "boolean", "string",
        "objectpath", "signature",
    }
    _ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "0": "\0", "'": "'", '"': '"', "\\": "\\"}
    _SEP = " \t\r\n,"

    def __init__(self, text):
        self.s = text
        self.i = 0

    def ws(self):
        while self.i < len(self.s) and self.s[self.i] in self._SEP:
            self.i += 1

    def take(self, ch):
        self.ws()
        if self.i >= len(self.s) or self.s[self.i] != ch:
            raise ValueError("expected %r at %d in %r" % (ch, self.i, self.s))
        self.i += 1

    def value(self):
        self.ws()
        if self.i >= len(self.s):
            raise ValueError("unexpected end of input: %r" % self.s)
        c = self.s[self.i]
        if c in "'\"":
            return self.string()
        if c == "<":
            self.i += 1
            v = self.value()
            self.take(">")
            return v
        if c == "@":
            while self.i < len(self.s) and not self.s[self.i].isspace():
                self.i += 1
            return self.value()
        if c == "(":
            return self.tuple_()
        if c == "[":
            return self.array()
        if c == "{":
            return self.dict_()
        return self.atom()

    def string(self):
        q = self.s[self.i]
        self.i += 1
        out = []
        while self.i < len(self.s):
            c = self.s[self.i]
            self.i += 1
            if c == q:
                return "".join(out)
            if c == "\\":
                if self.i >= len(self.s):
                    raise ValueError("dangling escape in %r" % self.s)
                e = self.s[self.i]
                self.i += 1
                if e in "uU":
                    n = 8 if e == "U" else 4
                    out.append(chr(int(self.s[self.i:self.i + n], 16)))
                    self.i += n
                else:
                    out.append(self._ESCAPES.get(e, e))
            else:
                out.append(c)
        raise ValueError("unterminated string in %r" % self.s)

    def tuple_(self):
        self.take("(")
        items = []
        while True:
            self.ws()
            if self.i < len(self.s) and self.s[self.i] == ")":
                self.i += 1
                return tuple(items)
            items.append(self.value())

    def array(self):
        self.take("[")
        if self.s[self.i:self.i + 5] == "byte ":
            vals = []
            while True:
                self.ws()
                if self.i < len(self.s) and self.s[self.i] == "]":
                    self.i += 1
                    return bytes(vals)
                vals.append(self.atom() & 0xFF)
        items = []
        while True:
            self.ws()
            if self.i < len(self.s) and self.s[self.i] == "]":
                self.i += 1
                return items
            items.append(self.value())

    def dict_(self):
        self.take("{")
        out = {}
        while True:
            self.ws()
            if self.i < len(self.s) and self.s[self.i] == "}":
                self.i += 1
                return out
            k = self.value()
            if self.s[self.i:self.i + 2] == "=>":
                self.i += 2
            else:
                self.take(":")
            out[k] = self.value()

    def atom(self):
        self.ws()
        end = self.i
        while end < len(self.s) and (self.s[end].isalnum() or self.s[end] in "_."):
            end += 1
        word = self.s[self.i:end]
        if word in ("true", "false"):
            self.i = end
            return word == "true"
        if word in self._TYPE_WORDS:
            self.i = end
            self.ws()
            if self.i < len(self.s) and self.s[self.i] in "'\"":
                return self.value()
            return self.number()
        return self.number()

    def number(self):
        self.ws()
        start = self.i
        while self.i < len(self.s) and (
            self.s[self.i] in "+-." or self.s[self.i].isdigit()
            or self.s[self.i] in "xabcdefABCDEF"
        ):
            self.i += 1
        tok = self.s[start:self.i]
        if not tok:
            raise ValueError("cannot parse value at %d in %r" % (start, self.s))
        try:
            return int(tok, 0)
        except ValueError:
            return float(tok)


def parse_gvariant(text):
    """Parse gdbus `call` stdout (one GVariant text value) into Python values.

    Variants are unwrapped, tuples become tuples, arrays become lists
    (legacy `[byte 0x..]` becomes bytes), and dicts become dicts.
    Raises ValueError on malformed input.
    """
    p = _Parser(text)
    v = p.value()
    p.ws()
    if p.i != len(p.s):
        raise ValueError("trailing data at %d in %r" % (p.i, text))
    return v
