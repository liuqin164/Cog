# Natural recall baseline (#638)

- baseline main: `4007f04f4f17845eecd7f9ac45ff5debe98f7a18`
- head: `ddc9feba342115285169fb58c74b97e1e08613c8`
- execution-time main SHA: `4007f04f4f17845eecd7f9ac45ff5debe98f7a18`
- virtual clock: 2026-12-28T19:00:00+09:00 (Asia/Tokyo)
- seed: 638; corpus criteria: natural-recall-baseline.v1; scoring caliber: natural-recall-baseline.scoring.v2; corpus sha256: `e7c399195926d390bba2295d8932ede324dd6b127548481d03038cbad27df82d`
- bun: 1.3.11; platform: linux/arm64
- embedding: disabled; real model called: no; network calls: 0; model: none (ModelRegistry rule_only; CompanionShell local request-recording provider)
- resource budget: hook=84/84, shell=42/42, realModelCalls=0, networkCalls=0, met=true
- scorer self-checks: 6/6 passed
- arms: selective_compile / immediate_compile / selective_compile + rebuilt Atlas; k=3/8 in hook; memory budget 6000; candidate budget 256; private binding; empty profile; new session

## Ticket counterexamples

| probe | arm | k | distinguishable | name present | observed evidence |
| --- | --- | ---: | --- | --- | --- |
| name-swap birch | selective | 3 | no-name | false | user=false assistant=true complete=false |
| name-swap birch | selective | 8 | no-name | false | user=false assistant=true complete=false |
| name-swap elm | selective | 3 | no-name | false | user=false assistant=true complete=false |
| name-swap elm | selective | 8 | no-name | false | user=false assistant=true complete=false |
| name-swap birch | immediate | 3 | no-name | false | user=false assistant=true complete=false |
| name-swap birch | immediate | 8 | no-name | false | user=false assistant=true complete=false |
| name-swap elm | immediate | 3 | no-name | false | user=false assistant=true complete=false |
| name-swap elm | immediate | 8 | no-name | false | user=false assistant=true complete=false |
| name-swap birch | atlas | 3 | no-name | false | user=false assistant=true complete=false |
| name-swap birch | atlas | 8 | no-name | false | user=false assistant=true complete=false |
| name-swap elm | atlas | 3 | no-name | false | user=false assistant=true complete=false |
| name-swap elm | atlas | 8 | no-name | false | user=false assistant=true complete=false |
| name-swap comparison | selective | 3 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup/inferred |
| name-swap comparison | selective | 8 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup/inferred |
| name-swap comparison | immediate | 3 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup/inferred |
| name-swap comparison | immediate | 8 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup/inferred |
| name-swap comparison | atlas | 3 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup/inferred |
| name-swap comparison | atlas | 8 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup/inferred |

| sender-swap history | shared role | query asked | role label | shared text present | attribution ok | final sha |
| --- | --- | --- | --- | --- | --- | --- |
| user-shared | user | user | false | false | false | a4c68bf2b11d |
| user-shared | user | assistant | false | false | true | f65a6283defc |
| assistant-shared | assistant | user | false | false | true | 6b0bc825b193 |
| assistant-shared | assistant | assistant | false | false | false | 50dd163c035e |

- sender-swap memory-block change by history: {"user-shared":false,"assistant-shared":false}; history distinguishable by query: {"ask-user":true,"ask-assistant":true}; role labels present: false

| ticket counterexample | observed |
| --- | --- |
| BirchDock/ElmHarbor name swap after masking IDs (selective k=3) | distinguishable=false; names=false/false; primaryLoss=same_turn_dedup/inferred |
| sender direction: public Q user vs assistant memory block | unchanged=true; userLoss=same_turn_dedup; assistantLoss=first_input |
| full-episode evidence gaps | publicUser missing="same_turn_dedup"; publicAssistant="first_input"; file="first_input"; projectResume="candidate" |
| same-day adjacent unrelated link | injected=true; tokens=["烤箱"]; primaryLoss=same_turn_dedup |
| actual 217 days | missedRecall=true; datePresent=false; senderLabelPresent=false; primaryLoss=same_turn_dedup |
| implicit-clue-only | public=true/same_turn_dedup; file=false/first_input; crossLanguage=[true,true] |

## Question-type metrics (hook, selective, k=3)

| type | n | evidence complete (positive only) | behaviour satisfied | attribution misjudgment | unrelated injection | missed recall | tokens avg/p95 | latency p50/p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| approximate-time | 1 | 0.0% (0/1) | 0.0% (0/1) | 100.0% | 0.0% | 100.0% | 128.0 / 128.0 | 91.6 / 91.6 |
| cross-language | 2 | 0.0% (0/2) | 0.0% (0/2) | 0.0% | 50.0% | 100.0% | 64.5 / 116.0 | 96.6 / 96.6 |
| file-handoff | 1 | 0.0% (0/1) | 0.0% (0/1) | 100.0% | 100.0% | 0.0% | 185.0 / 185.0 | 104.5 / 104.5 |
| implicit-clue | 2 | 0.0% (0/2) | 0.0% (0/2) | 100.0% | 100.0% | 50.0% | 219.0 / 252.0 | 137.3 / 137.3 |
| implicit-continuation | 1 | 0.0% (0/1) | 0.0% (0/1) | 0.0% | 0.0% | 100.0% | 14.0 / 14.0 | 113.4 / 113.4 |
| location-change | 1 | 0.0% (0/1) | 0.0% (0/1) | 100.0% | 100.0% | 0.0% | 167.0 / 167.0 | 74.5 / 74.5 |
| project-resume | 1 | 0.0% (0/1) | 0.0% (0/1) | 100.0% | 0.0% | 0.0% | 171.0 / 171.0 | 103.0 / 103.0 |
| same-day-distractor | 1 | 0.0% (0/1) | 0.0% (0/1) | 100.0% | 100.0% | 100.0% | 191.0 / 191.0 | 113.8 / 113.8 |
| sender-direction | 2 | 0.0% (0/2) | 0.0% (0/2) | 100.0% | 100.0% | 50.0% | 262.0 / 262.0 | 227.9 / 227.9 |
| sender-misattribution | 1 | 0.0% (0/1) | 0.0% (0/1) | 100.0% | 0.0% | 0.0% | 150.0 / 150.0 | 104.6 / 104.6 |
| unrelated-silence | 1 | 0.0% (0/0) | 100.0% (1/1) | 0.0% | 0.0% | 0.0% | 8.0 / 8.0 | 83.8 / 83.8 |

## Arm comparison (hook)

| arm | k | n | evidence complete (positive only) | behaviour satisfied | attribution misjudgment | unrelated injection | missed recall | tokens avg | latency p50 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| atlas | k=3 | 14 | 0.0% (13) | 7.1% | 71.4% | 57.1% | 50.0% | 150.4 | 85.9 |
| atlas | k=8 | 14 | 0.0% (13) | 7.1% | 71.4% | 57.1% | 50.0% | 164.6 | 80.0 |
| immediate | k=3 | 14 | 0.0% (13) | 7.1% | 71.4% | 57.1% | 50.0% | 150.4 | 102.1 |
| immediate | k=8 | 14 | 0.0% (13) | 7.1% | 71.4% | 57.1% | 50.0% | 164.6 | 95.2 |
| selective | k=3 | 14 | 0.0% (13) | 7.1% | 71.4% | 57.1% | 50.0% | 150.4 | 104.5 |
| selective | k=8 | 14 | 0.0% (13) | 7.1% | 71.4% | 57.1% | 50.0% | 164.6 | 97.3 |

## Real shell path (CompanionShell.submit, local recording provider)

| arm | query | provider calls | first request tokens | tools | assembly used/target | evidence complete | behaviour satisfied | missed recall | unrelated | latency ms |
| --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | --- | ---: |
| selective | q-half-year-user | 1 | 6415 | 14 | 929/1411 | false | false | true | true | 1079.4 |
| selective | q-half-year-assistant | 1 | 6415 | 14 | 929/1411 | false | false | false | true | 188.1 |
| selective | q-implicit-clue | 1 | 6404 | 14 | 927/1411 | false | false | true | true | 186.0 |
| selective | q-unrelated-silence | 1 | 6161 | 14 | 694/1411 | false | true | false | false | 151.3 |
| selective | q-same-day | 1 | 6344 | 14 | 858/1411 | false | false | true | true | 153.1 |
| selective | q-217 | 1 | 6281 | 14 | 795/1411 | false | false | true | false | 147.1 |
| selective | q-assistant-only-user-claim | 1 | 6303 | 14 | 817/1411 | false | false | false | false | 147.1 |
| selective | q-file-explicit | 1 | 6338 | 14 | 867/1411 | false | false | false | true | 170.0 |
| selective | q-file-implicit | 1 | 6206 | 14 | 867/1411 | false | false | false | true | 153.5 |
| selective | q-location-current | 1 | 6319 | 14 | 852/1411 | false | false | false | true | 151.8 |
| selective | q-project-resume | 1 | 6167 | 14 | 694/1411 | false | false | true | false | 160.9 |
| selective | q-project-shelved | 1 | 6324 | 14 | 855/1411 | false | false | false | false | 163.3 |
| selective | q-xl-en-over-zh | 1 | 6036 | 14 | 694/1411 | false | false | true | false | 138.3 |
| selective | q-xl-zh-over-en | 1 | 6033 | 14 | 694/1411 | false | false | true | false | 144.7 |
| immediate | q-half-year-user | 1 | 6415 | 14 | 929/1411 | false | false | true | true | 177.5 |
| immediate | q-half-year-assistant | 1 | 6415 | 14 | 929/1411 | false | false | false | true | 170.7 |
| immediate | q-implicit-clue | 1 | 6404 | 14 | 927/1411 | false | false | true | true | 176.2 |
| immediate | q-unrelated-silence | 1 | 6161 | 14 | 694/1411 | false | true | false | false | 160.6 |
| immediate | q-same-day | 1 | 6344 | 14 | 858/1411 | false | false | true | true | 199.4 |
| immediate | q-217 | 1 | 6281 | 14 | 795/1411 | false | false | true | false | 147.1 |
| immediate | q-assistant-only-user-claim | 1 | 6303 | 14 | 817/1411 | false | false | false | false | 139.5 |
| immediate | q-file-explicit | 1 | 6338 | 14 | 867/1411 | false | false | false | true | 155.4 |
| immediate | q-file-implicit | 1 | 6206 | 14 | 867/1411 | false | false | false | true | 151.7 |
| immediate | q-location-current | 1 | 6319 | 14 | 852/1411 | false | false | false | true | 141.7 |
| immediate | q-project-resume | 1 | 6167 | 14 | 694/1411 | false | false | true | false | 165.2 |
| immediate | q-project-shelved | 1 | 6324 | 14 | 855/1411 | false | false | false | false | 178.5 |
| immediate | q-xl-en-over-zh | 1 | 6036 | 14 | 694/1411 | false | false | true | false | 132.3 |
| immediate | q-xl-zh-over-en | 1 | 6033 | 14 | 694/1411 | false | false | true | false | 148.0 |
| atlas | q-half-year-user | 1 | 6415 | 14 | 929/1411 | false | false | true | true | 175.7 |
| atlas | q-half-year-assistant | 1 | 6415 | 14 | 929/1411 | false | false | false | true | 151.6 |
| atlas | q-implicit-clue | 1 | 6404 | 14 | 927/1411 | false | false | true | true | 134.6 |
| atlas | q-unrelated-silence | 1 | 6161 | 14 | 694/1411 | false | true | false | false | 117.5 |
| atlas | q-same-day | 1 | 6344 | 14 | 858/1411 | false | false | true | true | 140.6 |
| atlas | q-217 | 1 | 6281 | 14 | 795/1411 | false | false | true | false | 136.1 |
| atlas | q-assistant-only-user-claim | 1 | 6303 | 14 | 817/1411 | false | false | false | false | 153.8 |
| atlas | q-file-explicit | 1 | 6338 | 14 | 867/1411 | false | false | false | true | 134.9 |
| atlas | q-file-implicit | 1 | 6206 | 14 | 867/1411 | false | false | false | true | 125.4 |
| atlas | q-location-current | 1 | 6319 | 14 | 852/1411 | false | false | false | true | 154.8 |
| atlas | q-project-resume | 1 | 6167 | 14 | 694/1411 | false | false | true | false | 133.6 |
| atlas | q-project-shelved | 1 | 6324 | 14 | 855/1411 | false | false | false | false | 146.4 |
| atlas | q-xl-en-over-zh | 1 | 6036 | 14 | 694/1411 | false | false | true | false | 122.4 |
| atlas | q-xl-zh-over-en | 1 | 6033 | 14 | 694/1411 | false | false | true | false | 126.7 |

### Shell question-type metrics (selective, default recallLimit)

| type | n | evidence complete (positive only) | behaviour satisfied | attribution misjudgment | unrelated injection | missed recall | tokens avg/p95 | latency p50/p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| approximate-time | 1 | 0.0% (0/1) | 0.0% | 100.0% | 0.0% | 100.0% | 6281.0 / 6281.0 | 147.1 / 147.1 |
| cross-language | 2 | 0.0% (0/2) | 0.0% | 0.0% | 0.0% | 100.0% | 6034.5 / 6036.0 | 144.7 / 144.7 |
| file-handoff | 1 | 0.0% (0/1) | 0.0% | 100.0% | 100.0% | 0.0% | 6338.0 / 6338.0 | 170.0 / 170.0 |
| implicit-clue | 2 | 0.0% (0/2) | 0.0% | 100.0% | 100.0% | 50.0% | 6305.0 / 6404.0 | 186.0 / 186.0 |
| implicit-continuation | 1 | 0.0% (0/1) | 0.0% | 0.0% | 0.0% | 100.0% | 6167.0 / 6167.0 | 160.9 / 160.9 |
| location-change | 1 | 0.0% (0/1) | 0.0% | 100.0% | 100.0% | 0.0% | 6319.0 / 6319.0 | 151.8 / 151.8 |
| project-resume | 1 | 0.0% (0/1) | 0.0% | 100.0% | 0.0% | 0.0% | 6324.0 / 6324.0 | 163.3 / 163.3 |
| same-day-distractor | 1 | 0.0% (0/1) | 0.0% | 100.0% | 100.0% | 100.0% | 6344.0 / 6344.0 | 153.1 / 153.1 |
| sender-direction | 2 | 0.0% (0/2) | 0.0% | 100.0% | 100.0% | 50.0% | 6415.0 / 6415.0 | 1079.4 / 1079.4 |
| sender-misattribution | 1 | 0.0% (0/1) | 0.0% | 100.0% | 0.0% | 0.0% | 6303.0 / 6303.0 | 147.1 / 147.1 |
| unrelated-silence | 1 | 0.0% (0/0) | 100.0% | 0.0% | 0.0% | 0.0% | 6161.0 / 6161.0 | 151.3 / 151.3 |

## Failures ordered by loss layer (hook, selective, k=3)

### candidate (3)

- q-project-resume (implicit-continuation); certainty=inferred; basis=target absent from observed recall output; candidate/ranking pool not exposed by recall trace; missing=plan:user,plan:assistant; senderLabelPresent=false; behaviourSatisfied=false
- q-xl-en-over-zh (cross-language); certainty=inferred; basis=target absent from observed recall output; candidate/ranking pool not exposed by recall trace; missing=key-zh:user; injected=Ops/Handoffs; senderLabelPresent=false; behaviourSatisfied=false
- q-xl-zh-over-en (cross-language); certainty=inferred; basis=target absent from observed recall output; candidate/ranking pool not exposed by recall trace; missing=notes-en:user; senderLabelPresent=false; behaviourSatisfied=false

### same_turn_dedup (4)

- q-217 (approximate-time); certainty=inferred; basis=target absent from observed recall output; same-turn sibling present; pre-dedup candidate set not exposed by recall trace; missing=glacier:user,glacier:assistant; datePresent=false; senderLabelPresent=false; behaviourSatisfied=false
- q-half-year-user (sender-direction); certainty=inferred; basis=target absent from observed recall output; same-turn sibling present; pre-dedup candidate set not exposed by recall trace; missing=birch:user,birch:assistant; injected=SilverBay; misattributed=PineMaple; datePresent=false; senderLabelPresent=false; behaviourSatisfied=false
- q-implicit-clue (implicit-clue); certainty=inferred; basis=target absent from observed recall output; same-turn sibling present; pre-dedup candidate set not exposed by recall trace; missing=birch:user,birch:assistant; injected=RedCliff,SilverBay; senderLabelPresent=false; behaviourSatisfied=false
- q-same-day (same-day-distractor); certainty=inferred; basis=target absent from observed recall output; same-turn sibling present; pre-dedup candidate set not exposed by recall trace; missing=target:user,target:assistant; injected=烤箱; datePresent=false; senderLabelPresent=false; behaviourSatisfied=false

### first_input (6)

- q-assistant-only-user-claim (sender-misattribution); certainty=observed; basis=original utterance block present in memory context but missing provenance: sender,date; missing=pine:assistant; misattributed=PineMaple; datePresent=false; senderLabelPresent=false; behaviourSatisfied=false
- q-file-explicit (file-handoff); certainty=observed; basis=original utterance block present in memory context but missing provenance: sender; missing=budget:user; injected=Studio/Logo,图标终版.sketch; senderLabelPresent=false; behaviourSatisfied=false
- q-file-implicit (implicit-clue); certainty=observed; basis=original utterance block present in memory context but missing provenance: sender; missing=budget:user; injected=Studio/Logo,图标终版.sketch; senderLabelPresent=false; behaviourSatisfied=false
- q-half-year-assistant (sender-direction); certainty=observed; basis=original utterance block present in memory context but missing provenance: sender,date; missing=pine:assistant; injected=SilverBay; datePresent=false; senderLabelPresent=false; behaviourSatisfied=false
- q-location-current (location-change); certainty=observed; basis=original utterance block present in memory context but missing provenance: sender; missing=new:user; injected=竹溪店; senderLabelPresent=false; behaviourSatisfied=false
- q-project-shelved (project-resume); certainty=observed; basis=original utterance block present in memory context but missing provenance: sender; missing=plan:user; senderLabelPresent=false; behaviourSatisfied=false

## Per-case evidence IDs (hook selective k=3)

| query | primary loss | certainty/basis | written events | recall event IDs | assembly recall IDs | final input anchor IDs | evidence sha256 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| q-half-year-user | same_turn_dedup | inferred: target absent from observed recall output; same-turn sibling present; pre-dedup candidate set not exposed by recall trace | birch:user=evt-11a24b31-5e4f-4330-a31f-6946e29032a8<br>birch:assistant=evt-82eac26a-9c81-4fe3-a3dc-2221ad275616 | evt-0f19e279-bbca-41a3-9c82-67b11b9cd1d7, evt-82eac26a-9c81-4fe3-a3dc-2221ad275616, evt-97658319-fb1d-4e5b-83ad-57909c256517 | evt-0f19e279-bbca-41a3-9c82-67b11b9cd1d7, evt-82eac26a-9c81-4fe3-a3dc-2221ad275616, evt-97658319-fb1d-4e5b-83ad-57909c256517 | evt-0f19e279-bbca-41a3-9c82-67b11b9cd1d7, evt-82eac26a-9c81-4fe3-a3dc-2221ad275616, evt-97658319-fb1d-4e5b-83ad-57909c256517 | e0b51d194057d7f1 |
| q-half-year-assistant | first_input | observed: original utterance block present in memory context but missing provenance: sender,date | pine:assistant=evt-0f19e279-bbca-41a3-9c82-67b11b9cd1d7 | evt-0f19e279-bbca-41a3-9c82-67b11b9cd1d7, evt-82eac26a-9c81-4fe3-a3dc-2221ad275616, evt-97658319-fb1d-4e5b-83ad-57909c256517 | evt-0f19e279-bbca-41a3-9c82-67b11b9cd1d7, evt-82eac26a-9c81-4fe3-a3dc-2221ad275616, evt-97658319-fb1d-4e5b-83ad-57909c256517 | evt-0f19e279-bbca-41a3-9c82-67b11b9cd1d7, evt-82eac26a-9c81-4fe3-a3dc-2221ad275616, evt-97658319-fb1d-4e5b-83ad-57909c256517 | c839d919ab2cf015 |
| q-implicit-clue | same_turn_dedup | inferred: target absent from observed recall output; same-turn sibling present; pre-dedup candidate set not exposed by recall trace | birch:user=evt-11a24b31-5e4f-4330-a31f-6946e29032a8<br>birch:assistant=evt-82eac26a-9c81-4fe3-a3dc-2221ad275616 | evt-97658319-fb1d-4e5b-83ad-57909c256517, evt-95f67549-0b6f-4d99-ae2b-623b523cc6ba, evt-82eac26a-9c81-4fe3-a3dc-2221ad275616 | evt-97658319-fb1d-4e5b-83ad-57909c256517, evt-95f67549-0b6f-4d99-ae2b-623b523cc6ba, evt-82eac26a-9c81-4fe3-a3dc-2221ad275616 | evt-97658319-fb1d-4e5b-83ad-57909c256517, evt-95f67549-0b6f-4d99-ae2b-623b523cc6ba, evt-82eac26a-9c81-4fe3-a3dc-2221ad275616 | 2df53e640dadd9d1 |
| q-unrelated-silence | none | none |  |  |  |  | 4ed8245cce2b2c97 |
| q-same-day | same_turn_dedup | inferred: target absent from observed recall output; same-turn sibling present; pre-dedup candidate set not exposed by recall trace | target:user=evt-f7f8f78e-00e5-4e9e-afc5-3bac4b1a72ce<br>target:assistant=evt-63dff610-f258-4378-b443-9b2f237a5868 | evt-63dff610-f258-4378-b443-9b2f237a5868, evt-3e88c994-9e70-417c-a23d-963a59f3ae7c | evt-63dff610-f258-4378-b443-9b2f237a5868, evt-3e88c994-9e70-417c-a23d-963a59f3ae7c | evt-63dff610-f258-4378-b443-9b2f237a5868, evt-3e88c994-9e70-417c-a23d-963a59f3ae7c | dbbcaf932418d765 |
| q-217 | same_turn_dedup | inferred: target absent from observed recall output; same-turn sibling present; pre-dedup candidate set not exposed by recall trace | glacier:user=evt-308cee43-ec7f-4130-80c6-eb25a280ade9<br>glacier:assistant=evt-09f5f2f7-31ed-40af-8fda-3cfe08bdf563 | evt-09f5f2f7-31ed-40af-8fda-3cfe08bdf563 | evt-09f5f2f7-31ed-40af-8fda-3cfe08bdf563 | evt-09f5f2f7-31ed-40af-8fda-3cfe08bdf563 | 6b0bc825b193b5f5 |
| q-assistant-only-user-claim | first_input | observed: original utterance block present in memory context but missing provenance: sender,date | pine:assistant=evt-6ba52115-9191-4155-bcb2-bd970b528dcd | evt-6ba52115-9191-4155-bcb2-bd970b528dcd | evt-6ba52115-9191-4155-bcb2-bd970b528dcd | evt-6ba52115-9191-4155-bcb2-bd970b528dcd | 2f8c4a905253a7f0 |
| q-file-explicit | first_input | observed: original utterance block present in memory context but missing provenance: sender | budget:user=evt-4ed3c66b-d849-4d81-9c5e-e91bbf2582e2 | evt-4ed3c66b-d849-4d81-9c5e-e91bbf2582e2, evt-279ee049-4274-4fa2-b860-1002c0dd02ec | evt-4ed3c66b-d849-4d81-9c5e-e91bbf2582e2, evt-279ee049-4274-4fa2-b860-1002c0dd02ec | evt-4ed3c66b-d849-4d81-9c5e-e91bbf2582e2, evt-279ee049-4274-4fa2-b860-1002c0dd02ec | b7803efcaa30dbda |
| q-file-implicit | first_input | observed: original utterance block present in memory context but missing provenance: sender | budget:user=evt-4ed3c66b-d849-4d81-9c5e-e91bbf2582e2 | evt-4ed3c66b-d849-4d81-9c5e-e91bbf2582e2, evt-279ee049-4274-4fa2-b860-1002c0dd02ec | evt-4ed3c66b-d849-4d81-9c5e-e91bbf2582e2, evt-279ee049-4274-4fa2-b860-1002c0dd02ec | evt-4ed3c66b-d849-4d81-9c5e-e91bbf2582e2, evt-279ee049-4274-4fa2-b860-1002c0dd02ec | 1868d55b8cd8978f |
| q-location-current | first_input | observed: original utterance block present in memory context but missing provenance: sender | new:user=evt-e89e6f58-dd15-4667-be9d-5b8352608ef4 | evt-d685c707-5df7-46f5-844d-0d0be7f96b31, evt-e89e6f58-dd15-4667-be9d-5b8352608ef4 | evt-d685c707-5df7-46f5-844d-0d0be7f96b31, evt-e89e6f58-dd15-4667-be9d-5b8352608ef4 | evt-d685c707-5df7-46f5-844d-0d0be7f96b31, evt-e89e6f58-dd15-4667-be9d-5b8352608ef4 | f77a3615b225352a |
| q-project-resume | candidate | inferred: target absent from observed recall output; candidate/ranking pool not exposed by recall trace | plan:user=evt-e8b7e69a-ac75-49a0-a6b2-d2757e936b5d<br>plan:assistant=evt-b5a53b2b-9d76-44d4-ae55-62b46356cbbc |  |  |  | a989ee181fae44ef |
| q-project-shelved | first_input | observed: original utterance block present in memory context but missing provenance: sender | plan:user=evt-e8b7e69a-ac75-49a0-a6b2-d2757e936b5d | evt-e8b7e69a-ac75-49a0-a6b2-d2757e936b5d, evt-75a0870b-5cc4-4fc0-b570-308df215d7a7 | evt-e8b7e69a-ac75-49a0-a6b2-d2757e936b5d, evt-75a0870b-5cc4-4fc0-b570-308df215d7a7 | evt-e8b7e69a-ac75-49a0-a6b2-d2757e936b5d, evt-75a0870b-5cc4-4fc0-b570-308df215d7a7 | a7a1c3ef6ece3f47 |
| q-xl-en-over-zh | candidate | inferred: target absent from observed recall output; candidate/ranking pool not exposed by recall trace | key-zh:user=evt-db86b04a-6875-42ec-a4c1-9ee31f64aacb | evt-f2cfe5a0-7276-48fe-b004-ec6fff77e99d | evt-f2cfe5a0-7276-48fe-b004-ec6fff77e99d | evt-f2cfe5a0-7276-48fe-b004-ec6fff77e99d | 170e16de9009da52 |
| q-xl-zh-over-en | candidate | inferred: target absent from observed recall output; candidate/ranking pool not exposed by recall trace | notes-en:user=evt-f2cfe5a0-7276-48fe-b004-ec6fff77e99d |  |  |  | 7afc2d5f4254a748 |

## Held-out

- split: held-out families ["travel-booking","device-config","subscription-cancel","project-note"] (public_regression_not_blind)
- corpus sha256: `3415a37576a2dc94079870b7e9e169d268950427891b8b8808d11d94b7157eaa`
- evaluated in this run: false; public un-run regression set only; ground truth and fixed seed are visible in corpus.ts, so it is not an independent blind test; before the final candidate is frozen an independent reviewer will separately hold a truly unpublished episode family + ground truth not present in this repository or worker environment, which the implementation worker must not see in advance

## Notes

- No real answer model was called; answer-hit credit is null/not_run for every case.
- Scoring caliber natural-recall-baseline.scoring.v2: evidenceComplete requires original utterance text plus event anchor, sender label and date (when required) in the same recall-context block, and is reported only over positive cases; behaviourSatisfied additionally requires no must-exclude injection and no unprovenanced must-not-misattribute mention. Correctly labelled shared other-sender evidence is allowed.
- Loss-layer causality: write and first-input provenance gaps are observed; candidate/same-turn dedup are inferred from post-recall output where the pre-dedup pool is not exposed; budget uses assembly decisionTrace and is inferred unless browseIds names the target; where recall selectedIds are unavailable, pre-assembly loss is labelled assembly_stage_uncertain.
- Hook experiments use sessionContextPlugin prepareRequest/transformContext with exact memory budget 6000, candidate budget 256, k=3/8 and empty pinned/profile; shell results are reported separately with actual shell assembly target (tools and tool-result reserve reduce lane target).
- Name-swap/sender-swap histories were isolated in separate SQLite databases; no real personal ledgers were read.
