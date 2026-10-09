import { StringOption } from 'necord';

export class PlayDto {
  @StringOption({
    name: 'url',
    description: 'Link do vídeo do YouTube',
    required: true,
  })
  url!: string;
}
