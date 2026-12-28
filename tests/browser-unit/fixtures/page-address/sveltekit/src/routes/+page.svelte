<script>
const { data } = $props();
</script>

<h1>said {data.said}</h1>
<form method="POST">
  <input name="word" value="hi" />
  <button>Send</button>
</form>
