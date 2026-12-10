import Tacit.BlockRefinement

/-! Finite adapter for source effects arithmetic and the funded deposit record.
Body-hash equality and the decoded spend fields are explicit fixture inputs.
This does not execute proof verification, parsing, or a landing transaction. -/
open Tacit Tacit.BlockRefinement

def main : IO Unit := do
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    let words := (line.trim.splitOn " ").filter (· != "")
    match words.mapM String.toNat? with
    | some [asset, pool, supply, dep, ex, fee, paidIn, paidOut, nf0, nf1,
        key, root, bodyMatches, out0, out1, memo0, memo1, dest, to, note] =>
      let destination := if dest = 0 then Destination.none else
        if dest = 1 then Destination.address to else Destination.move to note
      let a : EffectArgs := ⟨asset, dep, ex, fee, paidIn, paidOut, nf0, nf1,
        key, root, bodyMatches != 0, out0, out1, memo0, memo1, destination⟩
      match effectsArithmetic ⟨pool, supply⟩ a with
      | none => stdout.putStrLn "none"
      | some e =>
        let record := match emittedDeposit a 99 with
          | none => "none"
          | some d => s!"{d.asset} {d.shares} {d.body} {d.amount}"
        stdout.putStrLn s!"some {e.paidIn} {e.refund} {e.paidOut} {e.sharesIn} {e.sharesOut} {e.tip} {record}"
    | _ => throw <| IO.userError "expected 20 natural-number effects fields"
