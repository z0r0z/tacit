import Tacit.BlockControlFlow

/-! Executable differential adapter for the source selector projection.
The bounded corpus deliberately includes raw Candidates that need not pass
`effectsArithmetic`: this checks selection control flow, not spend validity.
Proof/parser decisions and candidate effect fields are explicit fixtures.
-/
open Tacit Tacit.BlockRefinement Tacit.BlockControlFlow

private def fixtureArgs (asset : Nat) : EffectArgs :=
  ⟨asset, 0, 0, 0, 0, 0, 0, 0, 0, 0, false, 0, 0, 0, 0, .none⟩

private def runVector (ns : List Nat) : String :=
  let used := (ns.drop 1).take (ns[0]!)
  let held : Pools := fun a => ⟨ns[4 + 2*a]!, ns[5 + 2*a]!⟩
  let caps : Caps := fun a => ns[12+a]!
  let posts : List Posted := (List.range (ns[16]!)).map fun j =>
    let offset := 17 + 9*j
    let candidate := if ns[offset]! = 0 then none else
      some ⟨fixtureArgs ns[offset+1]!,
        ⟨ns[offset+2]!, 0, 0, ns[offset+3]!, 0, 0⟩,
        (ns.drop (offset+6)).take (ns[offset+5]!), ns[offset+4]! != 0⟩
    ⟨j, candidate⟩
  let selected := Tacit.BlockControlFlow.take caps held used posts
  String.intercalate " "
    (selected.taken.map (fun b => if b then "1" else "0") ++
      (List.range 4).flatMap (fun a =>
        [toString (selected.held a).units, toString (selected.held a).shares]))

def main : IO Unit := do
  let input ← IO.getStdin
  let output ← IO.getStdout
  repeat
    let line ← input.getLine
    if line.isEmpty then break
    let fields := (line.trim.splitOn " ").filter (· != "")
    match fields.mapM String.toNat? with
    | none => throw (IO.userError "selector fixture contains a non-natural token")
    | some nums =>
      if nums.length < 17 || nums.length != 17 + 9 * nums[16]! then
        throw (IO.userError "selector fixture length is inconsistent")
      output.putStrLn (runVector nums)
