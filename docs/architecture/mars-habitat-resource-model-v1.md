# Mars habitat resource experiment — model contract v2

## Intended use

This is an early concept-screening model for comparing resource budgets under a small set of explicit disturbances. It is intentionally not a digital twin and must not be used to size, certify, operate, or make crew-safety decisions about a real life-support system.

The first useful question is narrow:

> Given stated hypothetical resource inventories and conversion rates, which of a small number of candidate operating configurations retains more reserve under the same declared disturbance scenarios?

## State and units

All values are owner/model inputs; the tool does not silently supply NASA or hardware values.

| Quantity | Unit | Meaning |
|---|---|---|
| Power capacity / initial / generation | kWh | Stored electrical energy and daily generation |
| Water capacity / initial / recovery / use | L | Water inventory, daily recovered amount and crew use |
| Oxygen capacity / initial / generation / use | kg | Oxygen inventory, daily production and crew use |
| Food capacity / initial / production / use | kg | Food inventory, daily production and crew use |
| Thermal power demand | kWh/day | Electrical load allocated to thermal control |
| Crew | persons | Used only to multiply the supplied per-person daily resource rates |

The v2 model uses one discrete step per day and composes independent same-day disturbances before applying that day's resource flows. Power is allocated in declared priority order: thermal, oxygen generation, water recovery, then food production. Unserved loads are throttled through a bounded power fraction. Resulting production is reduced by the supplied efficiency and any matching fault event.

## Disturbance vocabulary

- dust: reduces that day's power generation by the supplied severity fraction.
- water_leak: increases that day's water loss by the supplied severity fraction of crew water demand.
- oxygen_fault: reduces that day's oxygen generation.
- food_fault: reduces that day's food production.
- thermal_fault: reduces the coarse thermal-availability indicator.

Scenarios are explicit and deterministic. A scenario may contain multiple distinct event types on the same day, but at most one event of each type per day. Events are normalized by day and type before simulation, so input ordering cannot change the result. This supports compound disturbances such as dust derating plus a water leak and oxygen-generation fault on the same day. Every candidate and baseline receives the same discovery scenarios. Candidate selection uses discovery results only; the sealed holdout scenario IDs are disjoint, and only the baseline plus discovery-selected candidate are evaluated on holdout.

## Outputs

Each run records a daily trace digest and minimum reserve ratios for power, water, oxygen, food and coarse thermal availability. Experiment-level metrics report the fraction of scenarios with at least one critical day, mean critical days, and worst reserve ratios. Candidate ordering is deterministic and prioritizes fewer critical scenarios, fewer critical days, then better minimum resource reserves. Holdout results are evaluation-only and do not alter selection.

A critical day is a screening threshold crossing in this model, not a medical or engineering safety boundary. Thresholds are software-level placeholders and must be justified before any serious external study.

## Verification and journal

The experiment receipt includes normalized inputs, model identity, separate discovery and holdout scenario-set digests, per-run evidence digests, per-arm digests, selection rationale and an experiment digest. The verifier recomputes the full experiment from the included inputs and compares the canonical result, rather than trusting supplied summary numbers. The Mission adapter requires an emitter and fails closed if the append-only Mission journal cannot record the observation.

## Explicit omissions

Version 1 does not model pressure, partial pressures, gas mixtures, CO2 removal, chemical reactions, water chemistry, fluid dynamics, pumps, filters, microbial contamination, detailed thermal inertia, habitat geometry, radiation, gravity, crew physiology, crop biology, food quality, hardware wear, fault diagnosis, repair operations, spare parts, crew time, logistics, communication delays or stochastic reliability. It is not calibrated to a real spacecraft or habitat.

Consequently, a favorable result means only that the supplied numbers perform favorably inside this simplified accounting model. It is not evidence that a real habitat is viable.

## Next scientifically useful extensions

1. Add model-parameter provenance (source URL/document, version, page/table, units, transformation, date, and confidence).
2. Make thresholds explicit, versioned experiment inputs instead of implicit constants.
3. Add a fault and repair state machine with repair time, spare-part consumption and crew-time budgets.
4. Add uncertainty ranges and sensitivity experiments without pretending that arbitrary random distributions are measured failure rates.
5. Compare model predictions with documented public test data and report residuals and applicability limits.
6. Have a second, independent implementation reproduce selected benchmark cases.

NASA's public ECLSS material describes relevant subsystem domains such as water recovery, oxygen generation, CO2 management and environment simulation. NASA's modeling and simulation standard (NASA-STD-7009B) and Systems Modeling Handbook (NASA-HDBK-1009A) are useful process references for credibility, scope, verification and validation. Their existence does not validate this NyaNinja model.
