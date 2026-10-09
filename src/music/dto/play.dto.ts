import { StringOption } from 'necord';

export class PlayDto {
  @StringOption({
    name: 'url',
    description: 'Link do vídeo ou playlist do YouTube',
    required: true,
  })
  url!: string;
}
