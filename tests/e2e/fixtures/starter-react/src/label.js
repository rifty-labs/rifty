export const label = 'label one';
document.title = label;
if (import.meta.hot)
  import.meta.hot.accept((next) => {
    document.title = `${next.label} hot`;
  });
