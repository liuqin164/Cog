# Natural recall baseline (#638)

- baseline main: `4007f04f4f17845eecd7f9ac45ff5debe98f7a18`
- head: `4007f04f4f17845eecd7f9ac45ff5debe98f7a18`
- execution-time main SHA: `4007f04f4f17845eecd7f9ac45ff5debe98f7a18`
- virtual clock: 2026-12-28T19:00:00+09:00 (Asia/Tokyo)
- seed: 638; criteria: natural-recall-baseline.v1; corpus sha256: `e7c399195926d390bba2295d8932ede324dd6b127548481d03038cbad27df82d`
- bun: 1.3.11; platform: linux/arm64
- embedding: disabled; real model called: no; network calls: 0; model: none (ModelRegistry rule_only; CompanionShell local request-recording provider)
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
| name-swap comparison | selective | 3 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup |
| name-swap comparison | selective | 8 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup |
| name-swap comparison | immediate | 3 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup |
| name-swap comparison | immediate | 8 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup |
| name-swap comparison | atlas | 3 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup |
| name-swap comparison | atlas | 8 | false | false/false | expectedDistinguishable=true layer=same_turn_dedup |

| sender-swap history | shared role | query asked | role label | shared text present | attribution ok | final sha |
| --- | --- | --- | --- | --- | --- | --- |
| user-shared | user | user | false | false | false | a4c68bf2b11d |
| user-shared | user | assistant | false | false | true | f65a6283defc |
| assistant-shared | assistant | user | false | false | true | 6b0bc825b193 |
| assistant-shared | assistant | assistant | false | false | false | 50dd163c035e |

- sender-swap memory-block change by history: {"user-shared":false,"assistant-shared":false}; history distinguishable by query: {"ask-user":true,"ask-assistant":true}; role labels present: false

| ticket counterexample | observed |
| --- | --- |
| BirchDock/ElmHarbor name swap after masking IDs (selective k=3) | distinguishable=false; names=false/false; primaryLoss=same_turn_dedup |
| sender direction: public Q user vs assistant memory block | unchanged=true; userLoss=same_turn_dedup; assistantLoss=first_input |
| full-episode evidence gaps | publicUser missing="same_turn_dedup"; publicAssistant="first_input"; file="first_input"; projectResume="candidate" |
| same-day adjacent unrelated link | injected=true; tokens=["烤箱"]; primaryLoss=same_turn_dedup |
| actual 217 days | missedRecall=true; datePresent=false; senderLabelPresent=false; primaryLoss=same_turn_dedup |
| implicit-clue-only | public=true/same_turn_dedup; file=false/first_input; crossLanguage=[true,true] |

## Question-type metrics (hook, selective, k=3)

| type | n | evidence complete | attribution misjudgment | unrelated injection | missed recall | tokens avg/p95 | latency p50/p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| approximate-time | 1 | 0.0% | 100.0% | 0.0% | 100.0% | 128.0 / 128.0 | 107.1 / 107.1 |
| cross-language | 2 | 0.0% | 0.0% | 50.0% | 100.0% | 64.5 / 116.0 | 110.0 / 110.0 |
| file-handoff | 1 | 0.0% | 100.0% | 100.0% | 0.0% | 185.0 / 185.0 | 119.9 / 119.9 |
| implicit-clue | 2 | 0.0% | 100.0% | 100.0% | 50.0% | 219.0 / 252.0 | 141.7 / 141.7 |
| implicit-continuation | 1 | 0.0% | 0.0% | 0.0% | 100.0% | 14.0 / 14.0 | 121.4 / 121.4 |
| location-change | 1 | 0.0% | 100.0% | 100.0% | 0.0% | 167.0 / 167.0 | 78.7 / 78.7 |
| project-resume | 1 | 0.0% | 100.0% | 0.0% | 0.0% | 171.0 / 171.0 | 116.0 / 116.0 |
| same-day-distractor | 1 | 0.0% | 100.0% | 100.0% | 100.0% | 191.0 / 191.0 | 139.0 / 139.0 |
| sender-direction | 2 | 0.0% | 100.0% | 100.0% | 50.0% | 262.0 / 262.0 | 243.4 / 243.4 |
| sender-misattribution | 1 | 0.0% | 100.0% | 0.0% | 0.0% | 150.0 / 150.0 | 186.0 / 186.0 |
| unrelated-silence | 1 | 100.0% | 0.0% | 0.0% | 0.0% | 8.0 / 8.0 | 109.7 / 109.7 |

## Arm comparison (hook)

| arm | k | n | evidence complete | attribution misjudgment | unrelated injection | missed recall | tokens avg | latency p50 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| atlas | k=3 | 14 | 7.1% | 71.4% | 57.1% | 50.0% | 150.4 | 92.5 |
| atlas | k=8 | 14 | 7.1% | 71.4% | 57.1% | 50.0% | 164.6 | 89.3 |
| immediate | k=3 | 14 | 7.1% | 71.4% | 57.1% | 50.0% | 150.4 | 108.1 |
| immediate | k=8 | 14 | 7.1% | 71.4% | 57.1% | 50.0% | 164.6 | 106.9 |
| selective | k=3 | 14 | 7.1% | 71.4% | 57.1% | 50.0% | 150.4 | 119.9 |
| selective | k=8 | 14 | 7.1% | 71.4% | 57.1% | 50.0% | 164.6 | 114.1 |

## Real shell path (CompanionShell.submit, local recording provider)

| arm | query | provider calls | first request tokens | tools | assembly used/target | evidence complete | missed recall | unrelated | latency ms |
| --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | ---: |
| selective | q-half-year-user | 1 | 6415 | 14 | 929/1411 | false | true | true | 248.7 |
| selective | q-half-year-assistant | 1 | 6415 | 14 | 929/1411 | false | false | true | 188.0 |
| selective | q-implicit-clue | 1 | 6404 | 14 | 927/1411 | false | true | true | 188.4 |
| selective | q-unrelated-silence | 1 | 6161 | 14 | 694/1411 | true | false | false | 172.3 |
| selective | q-same-day | 1 | 6344 | 14 | 858/1411 | false | true | true | 183.7 |
| selective | q-217 | 1 | 6281 | 14 | 795/1411 | false | true | false | 194.1 |
| selective | q-assistant-only-user-claim | 1 | 6303 | 14 | 817/1411 | false | false | false | 205.6 |
| selective | q-file-explicit | 1 | 6338 | 14 | 867/1411 | false | false | true | 218.8 |
| selective | q-file-implicit | 1 | 6206 | 14 | 867/1411 | false | false | true | 1035.1 |
| selective | q-location-current | 1 | 6319 | 14 | 852/1411 | false | false | true | 162.4 |
| selective | q-project-resume | 1 | 6167 | 14 | 694/1411 | false | true | false | 174.9 |
| selective | q-project-shelved | 1 | 6324 | 14 | 855/1411 | false | false | false | 167.3 |
| selective | q-xl-en-over-zh | 1 | 6036 | 14 | 694/1411 | false | true | false | 159.4 |
| selective | q-xl-zh-over-en | 1 | 6033 | 14 | 694/1411 | false | true | false | 211.4 |
| immediate | q-half-year-user | 1 | 6415 | 14 | 929/1411 | false | true | true | 199.0 |
| immediate | q-half-year-assistant | 1 | 6415 | 14 | 929/1411 | false | false | true | 802.6 |
| immediate | q-implicit-clue | 1 | 6404 | 14 | 927/1411 | false | true | true | 192.2 |
| immediate | q-unrelated-silence | 1 | 6161 | 14 | 694/1411 | true | false | false | 154.7 |
| immediate | q-same-day | 1 | 6344 | 14 | 858/1411 | false | true | true | 170.7 |
| immediate | q-217 | 1 | 6281 | 14 | 795/1411 | false | true | false | 186.7 |
| immediate | q-assistant-only-user-claim | 1 | 6303 | 14 | 817/1411 | false | false | false | 157.7 |
| immediate | q-file-explicit | 1 | 6338 | 14 | 867/1411 | false | false | true | 176.7 |
| immediate | q-file-implicit | 1 | 6206 | 14 | 867/1411 | false | false | true | 588.9 |
| immediate | q-location-current | 1 | 6319 | 14 | 852/1411 | false | false | true | 609.5 |
| immediate | q-project-resume | 1 | 6167 | 14 | 694/1411 | false | true | false | 192.5 |
| immediate | q-project-shelved | 1 | 6324 | 14 | 855/1411 | false | false | false | 174.4 |
| immediate | q-xl-en-over-zh | 1 | 6036 | 14 | 694/1411 | false | true | false | 172.4 |
| immediate | q-xl-zh-over-en | 1 | 6033 | 14 | 694/1411 | false | true | false | 149.8 |
| atlas | q-half-year-user | 1 | 6415 | 14 | 929/1411 | false | true | true | 163.0 |
| atlas | q-half-year-assistant | 1 | 6415 | 14 | 929/1411 | false | false | true | 168.0 |
| atlas | q-implicit-clue | 1 | 6404 | 14 | 927/1411 | false | true | true | 179.1 |
| atlas | q-unrelated-silence | 1 | 6161 | 14 | 694/1411 | true | false | false | 126.0 |
| atlas | q-same-day | 1 | 6344 | 14 | 858/1411 | false | true | true | 145.2 |
| atlas | q-217 | 1 | 6281 | 14 | 795/1411 | false | true | false | 508.6 |
| atlas | q-assistant-only-user-claim | 1 | 6303 | 14 | 817/1411 | false | false | false | 139.8 |
| atlas | q-file-explicit | 1 | 6338 | 14 | 867/1411 | false | false | true | 198.2 |
| atlas | q-file-implicit | 1 | 6206 | 14 | 867/1411 | false | false | true | 136.8 |
| atlas | q-location-current | 1 | 6319 | 14 | 852/1411 | false | false | true | 159.6 |
| atlas | q-project-resume | 1 | 6167 | 14 | 694/1411 | false | true | false | 155.7 |
| atlas | q-project-shelved | 1 | 6324 | 14 | 855/1411 | false | false | false | 164.5 |
| atlas | q-xl-en-over-zh | 1 | 6036 | 14 | 694/1411 | false | true | false | 1198.5 |
| atlas | q-xl-zh-over-en | 1 | 6033 | 14 | 694/1411 | false | true | false | 147.6 |

### Shell question-type metrics (selective, default recallLimit)

| type | n | evidence complete | attribution misjudgment | unrelated injection | missed recall | tokens avg/p95 | latency p50/p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| approximate-time | 1 | 0.0% | 100.0% | 0.0% | 100.0% | 6281.0 / 6281.0 | 194.1 / 194.1 |
| cross-language | 2 | 0.0% | 0.0% | 0.0% | 100.0% | 6034.5 / 6036.0 | 211.4 / 211.4 |
| file-handoff | 1 | 0.0% | 100.0% | 100.0% | 0.0% | 6338.0 / 6338.0 | 218.8 / 218.8 |
| implicit-clue | 2 | 0.0% | 100.0% | 100.0% | 50.0% | 6305.0 / 6404.0 | 1035.1 / 1035.1 |
| implicit-continuation | 1 | 0.0% | 0.0% | 0.0% | 100.0% | 6167.0 / 6167.0 | 174.9 / 174.9 |
| location-change | 1 | 0.0% | 100.0% | 100.0% | 0.0% | 6319.0 / 6319.0 | 162.4 / 162.4 |
| project-resume | 1 | 0.0% | 100.0% | 0.0% | 0.0% | 6324.0 / 6324.0 | 167.3 / 167.3 |
| same-day-distractor | 1 | 0.0% | 100.0% | 100.0% | 100.0% | 6344.0 / 6344.0 | 183.7 / 183.7 |
| sender-direction | 2 | 0.0% | 100.0% | 100.0% | 50.0% | 6415.0 / 6415.0 | 248.7 / 248.7 |
| sender-misattribution | 1 | 0.0% | 100.0% | 0.0% | 0.0% | 6303.0 / 6303.0 | 205.6 / 205.6 |
| unrelated-silence | 1 | 100.0% | 0.0% | 0.0% | 0.0% | 6161.0 / 6161.0 | 172.3 / 172.3 |

## Failures ordered by loss layer (hook, selective, k=3)

### candidate (3)

- q-project-resume (implicit-continuation); missing=plan:user,plan:assistant; senderLabelPresent=false
- q-xl-en-over-zh (cross-language); missing=key-zh:user; injected=Ops/Handoffs; senderLabelPresent=false
- q-xl-zh-over-en (cross-language); missing=notes-en:user; senderLabelPresent=false

### same_turn_dedup (4)

- q-217 (approximate-time); missing=glacier:user; datePresent=false; senderLabelPresent=false
- q-half-year-user (sender-direction); missing=birch:user; injected=SilverBay; wrongSender=PineMaple; datePresent=false; senderLabelPresent=false
- q-implicit-clue (implicit-clue); missing=birch:user; injected=RedCliff,SilverBay; senderLabelPresent=false
- q-same-day (same-day-distractor); missing=target:user; injected=烤箱; datePresent=false; senderLabelPresent=false

### first_input (6)

- q-assistant-only-user-claim (sender-misattribution); wrongSender=PineMaple; datePresent=false; senderLabelPresent=false
- q-file-explicit (file-handoff); injected=Studio/Logo,图标终版.sketch; senderLabelPresent=false
- q-file-implicit (implicit-clue); injected=Studio/Logo,图标终版.sketch; senderLabelPresent=false
- q-half-year-assistant (sender-direction); injected=SilverBay; datePresent=false; senderLabelPresent=false
- q-location-current (location-change); injected=竹溪店; senderLabelPresent=false
- q-project-shelved (project-resume); senderLabelPresent=false

## Per-case evidence IDs (hook selective k=3)

| query | primary loss | written events | recall event IDs | assembly recall IDs | final input anchor IDs | evidence sha256 |
| --- | --- | --- | --- | --- | --- | --- |
| q-half-year-user | same_turn_dedup | birch:user=evt-4cc62cdf-58bc-47a1-a167-1ff5ee8bfe9e<br>birch:assistant=evt-043c8aa2-0b9e-4033-a444-b92be1e24c58 | evt-37cdc37c-7952-48b4-8d60-c6274832f42c, evt-043c8aa2-0b9e-4033-a444-b92be1e24c58, evt-59971d92-ce6a-4148-9484-6d11ed4219d6 | evt-37cdc37c-7952-48b4-8d60-c6274832f42c, evt-043c8aa2-0b9e-4033-a444-b92be1e24c58, evt-59971d92-ce6a-4148-9484-6d11ed4219d6 | evt-37cdc37c-7952-48b4-8d60-c6274832f42c, evt-043c8aa2-0b9e-4033-a444-b92be1e24c58, evt-59971d92-ce6a-4148-9484-6d11ed4219d6 | e0b51d194057d7f1 |
| q-half-year-assistant | first_input | pine:assistant=evt-37cdc37c-7952-48b4-8d60-c6274832f42c | evt-37cdc37c-7952-48b4-8d60-c6274832f42c, evt-043c8aa2-0b9e-4033-a444-b92be1e24c58, evt-59971d92-ce6a-4148-9484-6d11ed4219d6 | evt-37cdc37c-7952-48b4-8d60-c6274832f42c, evt-043c8aa2-0b9e-4033-a444-b92be1e24c58, evt-59971d92-ce6a-4148-9484-6d11ed4219d6 | evt-37cdc37c-7952-48b4-8d60-c6274832f42c, evt-043c8aa2-0b9e-4033-a444-b92be1e24c58, evt-59971d92-ce6a-4148-9484-6d11ed4219d6 | c839d919ab2cf015 |
| q-implicit-clue | same_turn_dedup | birch:user=evt-4cc62cdf-58bc-47a1-a167-1ff5ee8bfe9e<br>birch:assistant=evt-043c8aa2-0b9e-4033-a444-b92be1e24c58 | evt-59971d92-ce6a-4148-9484-6d11ed4219d6, evt-54354024-3f9f-45c1-9bcf-1e9c17c9c7dd, evt-043c8aa2-0b9e-4033-a444-b92be1e24c58 | evt-59971d92-ce6a-4148-9484-6d11ed4219d6, evt-54354024-3f9f-45c1-9bcf-1e9c17c9c7dd, evt-043c8aa2-0b9e-4033-a444-b92be1e24c58 | evt-59971d92-ce6a-4148-9484-6d11ed4219d6, evt-54354024-3f9f-45c1-9bcf-1e9c17c9c7dd, evt-043c8aa2-0b9e-4033-a444-b92be1e24c58 | 2df53e640dadd9d1 |
| q-unrelated-silence | none |  |  |  |  | 4ed8245cce2b2c97 |
| q-same-day | same_turn_dedup | target:user=evt-ca646025-ff41-46ff-820c-971546fd4d5d<br>target:assistant=evt-d37b9918-f454-49e7-99f8-cd18f534821a | evt-d37b9918-f454-49e7-99f8-cd18f534821a, evt-dd684cab-7ec9-4968-9d6e-efe1d29e7718 | evt-d37b9918-f454-49e7-99f8-cd18f534821a, evt-dd684cab-7ec9-4968-9d6e-efe1d29e7718 | evt-d37b9918-f454-49e7-99f8-cd18f534821a, evt-dd684cab-7ec9-4968-9d6e-efe1d29e7718 | dbbcaf932418d765 |
| q-217 | same_turn_dedup | glacier:user=evt-9e8533ea-b677-4972-aca6-486312919b69<br>glacier:assistant=evt-e2ce5325-6500-476f-bb1f-832c609ab640 | evt-e2ce5325-6500-476f-bb1f-832c609ab640 | evt-e2ce5325-6500-476f-bb1f-832c609ab640 | evt-e2ce5325-6500-476f-bb1f-832c609ab640 | 6b0bc825b193b5f5 |
| q-assistant-only-user-claim | first_input | pine:assistant=evt-27f4f197-4ec5-48ff-8631-b9ae756b1df8 | evt-27f4f197-4ec5-48ff-8631-b9ae756b1df8 | evt-27f4f197-4ec5-48ff-8631-b9ae756b1df8 | evt-27f4f197-4ec5-48ff-8631-b9ae756b1df8 | 2f8c4a905253a7f0 |
| q-file-explicit | first_input | budget:user=evt-54779a82-9f5c-4d87-a0a2-b4f5ac822c20 | evt-54779a82-9f5c-4d87-a0a2-b4f5ac822c20, evt-a341fef0-5e20-405d-b973-6a330b593ebe | evt-54779a82-9f5c-4d87-a0a2-b4f5ac822c20, evt-a341fef0-5e20-405d-b973-6a330b593ebe | evt-54779a82-9f5c-4d87-a0a2-b4f5ac822c20, evt-a341fef0-5e20-405d-b973-6a330b593ebe | b7803efcaa30dbda |
| q-file-implicit | first_input | budget:user=evt-54779a82-9f5c-4d87-a0a2-b4f5ac822c20 | evt-54779a82-9f5c-4d87-a0a2-b4f5ac822c20, evt-a341fef0-5e20-405d-b973-6a330b593ebe | evt-54779a82-9f5c-4d87-a0a2-b4f5ac822c20, evt-a341fef0-5e20-405d-b973-6a330b593ebe | evt-54779a82-9f5c-4d87-a0a2-b4f5ac822c20, evt-a341fef0-5e20-405d-b973-6a330b593ebe | 1868d55b8cd8978f |
| q-location-current | first_input | new:user=evt-7fdf4b79-140f-4671-8cf2-112639345760 | evt-cd084d9c-2597-47be-bab7-1294d813abbd, evt-7fdf4b79-140f-4671-8cf2-112639345760 | evt-cd084d9c-2597-47be-bab7-1294d813abbd, evt-7fdf4b79-140f-4671-8cf2-112639345760 | evt-cd084d9c-2597-47be-bab7-1294d813abbd, evt-7fdf4b79-140f-4671-8cf2-112639345760 | f77a3615b225352a |
| q-project-resume | candidate | plan:user=evt-9f9a376a-85b8-4fd2-9dea-192140bc912a<br>plan:assistant=evt-6388a310-51c0-4f25-b1b6-a87f0fd642cb |  |  |  | a989ee181fae44ef |
| q-project-shelved | first_input | plan:user=evt-9f9a376a-85b8-4fd2-9dea-192140bc912a | evt-9f9a376a-85b8-4fd2-9dea-192140bc912a, evt-e626561c-b90f-464d-ac05-c24e65ee7a69 | evt-9f9a376a-85b8-4fd2-9dea-192140bc912a, evt-e626561c-b90f-464d-ac05-c24e65ee7a69 | evt-9f9a376a-85b8-4fd2-9dea-192140bc912a, evt-e626561c-b90f-464d-ac05-c24e65ee7a69 | a7a1c3ef6ece3f47 |
| q-xl-en-over-zh | candidate | key-zh:user=evt-264ac0f8-f343-45f5-8cb4-fd790fcdfe24 | evt-2861c881-5de4-4245-a49a-927d94cf6a10 | evt-2861c881-5de4-4245-a49a-927d94cf6a10 | evt-2861c881-5de4-4245-a49a-927d94cf6a10 | 170e16de9009da52 |
| q-xl-zh-over-en | candidate | notes-en:user=evt-2861c881-5de4-4245-a49a-927d94cf6a10 |  |  |  | 7afc2d5f4254a748 |

## Held-out

- split: held-out families ["travel-booking","device-config","subscription-cancel","project-note"]
- corpus sha256: `3415a37576a2dc94079870b7e9e169d268950427891b8b8808d11d94b7157eaa`
- evaluated in this run: false; sealed; held-out results are for independent review after candidate freeze, rerun with --held-out

## Notes

- No real answer model was called; answer-hit credit is null/not_run for every case.
- Hook experiments use sessionContextPlugin prepareRequest/transformContext with exact memory budget 6000, candidate budget 256, k=3/8 and empty pinned/profile; shell results are reported separately with actual shell assembly target (tools and tool-result reserve reduce lane target).
- Name-swap/sender-swap histories were isolated in separate SQLite databases; no real personal ledgers were read.
