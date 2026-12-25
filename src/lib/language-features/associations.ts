interface Language {
  id: string;
  filenames?: string[];
  extensions?: string[];
  aliases?: string[];
}

export function contributedLanguage(path: string, extensions: {enabled: boolean; contributes?: {languages?: Language[]}}[]) {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  let match: Language | undefined;
  let length = 0;
  for (const extension of extensions) {
    if (!extension.enabled) continue;
    for (const language of extension.contributes?.languages ?? []) {
      if (!language.id) continue;
      if (language.filenames?.some(file => file.toLowerCase() === name)) return language;
      for (const suffix of language.extensions ?? []) {
        if (suffix.length > length && name.endsWith(suffix.toLowerCase())) {
          match = language;
          length = suffix.length;
        }
      }
    }
  }
  return match;
}
