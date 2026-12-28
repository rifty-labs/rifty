let said = 'nothing';
export const load = () => ({ said });
export const actions = {
  default: async ({ request }) => {
    said = (await request.formData()).get('word');
  },
};
