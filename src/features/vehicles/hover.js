  // ---------- Hover info (mouse): rest on any vehicle for 1 s, at any zoom ----------
  var HOVER_MS = 1000, hoverTimer = 0, hoverV = null;
  var hoverTip = L.tooltip({ direction: 'top', offset: [0, -8], className: 'hover-tip', opacity: 1 });
  function hideHover() {
    clearTimeout(hoverTimer); hoverTimer = 0;
    if (hoverV) { map.closeTooltip(hoverTip); hoverV = null; }
  }
  function hookHover(v, marker) {
    marker.on('mouseover', function () {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(function () {
        if (marker.isPopupOpen()) return;
        hoverV = v;
        hoverTip.setLatLng(marker.getLatLng()).setContent(vehHoverHtml(v));
        map.openTooltip(hoverTip);
        fillFresh(hoverTip.getElement(), v);
      }, HOVER_MS);
    });
    marker.on('mouseout click', hideHover);
  }

