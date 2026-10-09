import { IntegerOption } from 'necord';

export class RemoveDto {
  @IntegerOption({
    name: 'posicao',
    description:
      'Posição na fila (veja /queue). Sem ela, remove a última adicionada',
    required: false,
    min_value: 1,
  })
  posicao?: number;
}
