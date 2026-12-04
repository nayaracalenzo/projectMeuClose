# Alteração de status em lote na Produção

`PUT /products/bulk-status` requer autenticação e aceita de 1 a 10 IDs numéricos distintos, além do ID do novo status.

```json
{ "productIds": [120, 121], "statusId": 3 }
```

A resposta HTTP 200 informa quantos itens mudaram de status. Itens já no destino ficam fora da contagem.

```json
{ "updatedCount": 2 }
```

Um status inválido, um pedido indisponível ou uma peça cancelada faz a API responder HTTP 400 com `{ "message": "..." }`. O lote é validado e atualizado em uma única transação.

Na tela de Produção, `GET /products?productionOnly=true` informa `canUpdateProductionStatus` por item. A seleção é limitada à página atual. A edição altera somente o status dos produtos. O cancelamento continua no fluxo da venda.

A listagem também retorna `productMode` quando o item da venda tem modalidade de produção cadastrada, como ajuste ou reforma. A coluna Descrição usa esse campo para seguir o mesmo formato dos itens da venda.
