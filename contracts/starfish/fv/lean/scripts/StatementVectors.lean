import Tacit.Statement
open Tacit.Statement

def parseHex (s : String) : Nat := s.toList.foldl (fun n c =>
  n * 16 + if c.toNat ≤ 57 then c.toNat - 48 else c.toNat - 87) 0

def asWord (n : Nat) : Word := ⟨n % wordLimit, Nat.mod_lt _ (by decide)⟩
def asU64 (n : Nat) : U64 := ⟨n % limbLimit, Nat.mod_lt _ (by decide)⟩
def asU32 (n : Nat) : U32 := ⟨n % 4294967296, Nat.mod_lt _ (by decide)⟩
def asAddress (n : Nat) : Address := ⟨n % addressLimit, Nat.mod_lt _ (by decide)⟩

def hexDigit (n : Nat) : Char := Char.ofNat (if n < 10 then 48+n else 87+n)
def hexByte (b : Byte) : String := String.mk [hexDigit (b.val / 16), hexDigit (b.val % 16)]

def main : IO Unit := do
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    let ns := ((line.trim.splitOn " ").filter (· != "")).map parseHex
    if ns.length != 29 then throw <| IO.userError "expected 29 hexadecimal fields"
    let w := fun i => asWord ns[i]!
    let u := fun i => asU64 ns[i]!
    let quad := fun i => (⟨u i, u (i+1), u (i+2), u (i+3)⟩ : Quad)
    let statement : Public := {
      prev := w 0, next := w 1, prevRoot := w 2, nextRoot := w 3,
      outputsHash := w 4, nullifiersHash := w 5, anchorsHash := w 6,
      depositsHash := w 7, exitsHash := w 8, relation := w 9,
      queueLen := u 10, queueHash := w 11,
      timing := ⟨asU32 ns[12]!, asAddress ns[13]!, u 14⟩,
      pools01 := quad 15, pools23 := quad 19,
      migrationsHash := w 23, migrationTotalsHash := w 24, caps := quad 25 }
    stdout.putStrLn (String.join ((encodeBytes statement).map hexByte))
