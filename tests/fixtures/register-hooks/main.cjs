console.log(
  'main',
  require.main === module,
  module.id,
  process.mainModule === module,
  require('dual'),
);
