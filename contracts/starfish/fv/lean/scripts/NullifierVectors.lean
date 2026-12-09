import Tacit.NullifierTree

open Tacit.NullifierTree

private def hexNat (s : String) : Nat :=
  s.foldl (fun acc c => acc * 16 +
    (if c.toNat ≥ 97 then c.toNat - 97 + 10 else c.toNat - 48)) 0

private def hashes (s : String) : List Nat :=
  if s.isEmpty then [] else (s.splitOn ",").map hexNat

private def table (s : String) : List (Nat × Nat × Nat) :=
  (s.splitOn ",").map fun row =>
    match row.splitOn ":" with
    | [a,b,c] => (hexNat a, hexNat b, hexNat c)
    | _ => (0,0,0)

private def oracle (rows : List (Nat × Nat × Nat)) (a b : Nat) : Nat :=
  match rows.find? (fun r => r.1 == a && r.2.1 == b) with
  | some r => r.2.2
  | none => 0

def main : IO Unit := do
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    match line.trim.splitOn "|" with
    | [size,index,key,root,low,next,lp,sp,expected,rows] =>
      let w : Witness := ⟨hexNat low, hexNat next, index.toNat!, hashes lp, hashes sp⟩
      let result := nfInsert (oracle (table rows)) (hexNat root) size.toNat! (hexNat key) w
      let exp := if expected == "none" then none else some (hexNat expected)
      if result != exp then
        throw <| IO.userError s!"nullifier model mismatch: size={size}, index={index}, key={key}"
      stdout.putStrLn (if result.isSome then "accept" else "reject")
    | _ => throw <| IO.userError "malformed nullifier vector"
