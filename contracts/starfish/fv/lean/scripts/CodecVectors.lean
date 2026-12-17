import Tacit.SpendByteParser

open Tacit.ByteCodec Tacit.SpendByteCodec Tacit.SpendByteParser Tacit.SpendShape

private def digit (c : Char) : Nat :=
  if c ≥ 'a' then c.toNat - 'a'.toNat + 10 else c.toNat - '0'.toNat

private def parseHexLoop : List Char → Bytes → Bytes
  | a::b::rest, acc => parseHexLoop rest (⟨(16*digit a+digit b)%256,by omega⟩::acc)
  | _, acc => acc.reverse

private def parseHex (chars : List Char) : Bytes := parseHexLoop chars []

private def hexChar (n : Nat) : Char :=
  Char.ofNat (if n < 10 then '0'.toNat+n else 'a'.toNat+n-10)

private def hex (bytes : Bytes) : String :=
  String.mk (bytes.flatMap fun b => [hexChar (b.val/16),hexChar (b.val%16)])


def main (args : List String) : IO Unit := do
  let input ← IO.FS.readFile args[0]!
  for line in input.splitOn "\n" do
    if line.isEmpty then continue
    let parts := line.splitOn "|"
    let kind := parts[0]!
    if kind == "u32" || kind == "u64" then
      let bytes := parseHex parts[1]!.toList
      let width := if kind == "u32" then 32 else 64
      let fuel := if kind == "u32" then 5 else 10
      match readUnsigned fuel (2^width) bytes with
      | none => IO.println s!"{kind}|ERR"
      | some (n,rest) => IO.println s!"{kind}|{n}|{hex rest}|{hex (encodeVar n)}"
    else if kind == "monty" then
      match readMonty (parseHex parts[1]!.toList) with
      | none => IO.println "monty|ERR"
      | some n => IO.println s!"monty|{hex (encodeMonty n)}"
    else if kind == "shape" then
      let counts := (parts[1]!.splitOn ",").map String.toNat!
      let p := metadataWithSiblings counts
      let bytes := parseHex parts[4]!.toList
      let announced := parts[2]!.toNat!
      let announcedFields := parts[3]!.toNat!
      let native := readLayout 10 (2^64) (spendLayout p) bytes
      let guest := readLayout 5 (2^32) (spendLayout p) bytes
      match native,guest with
      | some (atoms,[]),some (guestAtoms,[]) =>
          if atoms == guestAtoms && encode atoms == bytes && bytes.length == encodedLen p &&
              bytes.length == announced && announcedFields == fixedFieldElements then
            IO.println s!"shape|{parts[1]!}|{announced}|{announcedFields}|OK32+64"
          else IO.println s!"shape|{parts[1]!}|{announced}|{announcedFields}|MISMATCH"
      | _,_ => IO.println s!"shape|{parts[1]!}|{announced}|{announcedFields}|ERR"
    else throw (IO.userError s!"unknown record {kind}")
