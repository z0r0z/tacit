import Tacit.Conformance

open Tacit

def main : IO Unit := do
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    let words := (line.trim.splitOn " ").filter (· != "")
    let ns := words.map String.toNat!
    match ns with
    | [asset, pool, supply, paid, shares, minimum] =>
      let p : Block.Pool := ⟨pool, supply⟩
      let c := if Conformance.covers p asset paid shares then 1 else 0
      let e := if Conformance.pays p asset paid shares then 1 else 0
      let t := match Conformance.tip p asset shares minimum with
        | some n => toString n
        | none => "none"
      let k := match Conformance.cost p asset shares with
        | some n => toString n
        | none => "none"
      stdout.putStrLn s!"{c} {e} {Conformance.bought p asset paid} {Conformance.paidOut p asset shares} {t} {Conformance.leastFee p asset} {k}"
    | _ => throw <| IO.userError "expected asset pool supply paid shares minimum"
