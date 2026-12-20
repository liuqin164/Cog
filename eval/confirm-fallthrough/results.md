# Confirm-word fall-through (#618)

Live: Cog offered a repo-scan plugin in prose; Ryu replied 可以; `submit()` matched the confirm regex with no pending proposal and answered 现在没有待确认的提议，不需要确认。 The message never reached the model.

Fix: `shell/src/app.ts` no longer answers bare confirm/cancel words itself. With nothing pending they run as normal chat, so the model receives the confirmation and can act on the offer it just made.

## Real-dialogue probes

Isolated data dirs under `/tmp/cog618`, real DeepSeek V4.1 Flash through the local gateway, each turn a separate `once` process (history persists in the data dir):

| dir | turns | result |
|---|---|---|
| b | 可以 (nothing pending) | model received it: 好的，不过刚才这条我这边没接到具体指代——你是在同意哪件事？ |
| d | verbal plan + offer of a one-off scan; 可以 | model received the 可以, wrote and tested the one-off command, replied with the result |
| h | 我想要个最小的插件…做成第一版就直接 propose_plugin | `plugin_proposed` written in that turn: hello-command staged, awaiting approval |
| e,f | repo-scan plugin | user confirmations reach the model; the model keeps developing across the 16-round tool cap and defers the proposal to the next turn instead of being cut off by a canned reply |

Before the fix, the same b/d inputs hit the removed branch: canned 现在没有待确认的提议，不需要确认。 and no provider call.
