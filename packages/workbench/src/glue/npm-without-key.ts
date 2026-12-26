/** Of the command line, what may be printed: no value of a key, no `user:pass@`. */
export const withoutKey = (text: string): string =>
  text
    .replace(
      /((?:(?<![^\s"'])-+|npm_config_)(?:[^\s=]*:)?_\w+(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi,
      '$1***',
    )
    .replace(/:\/\/[^/\s@]*@/g, '://***@');
