import TacitPrivacy

/-!
Every declaration of the package, with the axioms it depends on.  Run with
`lake env lean scripts/Axioms.lean` (the package must be built).  Prints a summary and every
declaration that uses an axiom other than `propext`, `Classical.choice`, `Quot.sound`
(this includes `sorryAx`).
-/

open Lean

#eval show CoreM Unit from do
  let env ← getEnv
  let allowed : List Name := [`propext, `Classical.choice, `Quot.sound]
  let mut total := 0
  let mut seen : NameSet := {}
  let mut bad : Array (Name × Array Name) := #[]
  for (n, ci) in env.constants.map₁.toList do
    if (`TacitPrivacy).isPrefixOf n && !n.isInternalDetail then
      match ci with
      | .thmInfo _ | .defnInfo _ | .opaqueInfo _ | .axiomInfo _ =>
        total := total + 1
        let axs ← Lean.collectAxioms n
        for a in axs do seen := seen.insert a
        if axs.any (fun a => !allowed.contains a) then bad := bad.push (n, axs)
      | _ => pure ()
  let names := (seen.toList.map toString).toArray.qsort (· < ·)
  IO.println s!"declarations checked: {total}"
  IO.println s!"axioms used (union): {names.toList}"
  IO.println s!"declarations using any other axiom: {bad.size}"
  for (n, axs) in bad do
    IO.println s!"  {n}: {axs}"
