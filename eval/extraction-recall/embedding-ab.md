# Embedding 模型 A/B（只测不换）

- 语料：278 轮用户文本，45 条非排除查询；query prefix：`为这个句子生成表示以用于检索相关文章：`
- cacheDir：`/home/liuqin164/Cog/.cogmem/extraction-recall/models`

| 模型 | 状态 | 维度 | 磁盘 | loadMs | embedMs | Recall@1 | Recall@8 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Xenova/bge-base-zh-v1.5 | current | 768 | 98.5 MB | 2414 | 5452 | 35/45 (77.8%) | 45/45 (100.0%) |
| Xenova/bge-small-zh-v1.5 | candidate-small | 512 | 23.3 MB | 780 | 1240 | 33/45 (73.3%) | 43/45 (95.6%) |

结论：产品 embedding 保持当前模型不变，候选只做 A/B 记录。

