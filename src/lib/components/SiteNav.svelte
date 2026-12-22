<script lang="ts">
	// The bar across the org's own apps, on an install outside workers.vc. Its HQ serves
	// the script (embed/nav.js); VITE_SITE_NAV_SRC says where. Unset, nothing shows.
	import { onMount } from 'svelte';

	const src = import.meta.env.VITE_SITE_NAV_SRC as string | undefined;

	onMount(() => {
		if (!src || document.querySelector('script[data-site-nav]')) return;
		const s = document.createElement('script');
		s.src = src;
		s.dataset.siteNav = '';
		document.head.appendChild(s);
	});
</script>

{#if src}<site-nav></site-nav>{/if}
