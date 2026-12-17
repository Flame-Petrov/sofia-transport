  // Two independent 128 x 64 sheets per design. A sheet spans two bays, one floor.
  // Alpha is a material mask: masonry 255, painted trim 0, emissive glass 112.
  var cityMaterials = (function () {
    var pixels, accents = [0xb65c42,0x477d80,0xcc8731,0x42688a,0x917155,0x708457];
    function paint(data,design,ground) {
      var family=Math.floor(design/6), v=design%6, accent=accents[v];
      var start=(design*2+(ground?0:1))*8192;
      function box(x,y,w,h,rgb,mask) {
        var col=(mask||0)<<24 | (rgb&255)<<16 | rgb&65280 | rgb>>>16;
        var end=Math.min(64,y+h), a=Math.max(0,x), b=Math.min(128,x+w);
        for (var j=Math.max(0,y);j<end;j++) data.fill(col,start+j*128+a,start+j*128+b);
      }
      function stone(x,y,w,h,tone) { box(x,y,w,h,tone*65793,255); }
      function windowBay(x,y,w,h,panes,frame,transom) {
        stone(x-2,y-2,w+4,h+6,194);
        box(x-1,y-1,w+2,h+2,frame);
        box(x+1,y+1,w-2,h-2,0x38505f,112);
        box(x+1,y+2,w-2,Math.floor(h*.55),0x637b88,112);
        box(x+1,y+2,Math.floor(w*.32),h-4,0x526978,112);
        box(x+1,y+1,w-2,3,0x30414d,112);
        for(var p=1;p<panes;p++) box(x+Math.floor(w*p/panes)-1,y,2,h,frame);
        if(transom) box(x,y+Math.floor(h*.31),w,2,frame);
        stone(x-2,y+h+1,w+4,2,252);
      }
      var tall=family===8, flats=family<6, cottage=family===6, villa=family===7;
      var school=family===13||family===14, historic=family===4||family===16;
      var market=family===11||family===12, works=family===17||family===18;
      var industrial=works||family===11;
      var frame=([0,1,5,13,14,15].includes(family) && v!==3) ? 0xedece3 : 0x343e45;
      stone(0,0,128,64,248);
      if(family===0||family===5) {
        stone(0,0,128,2,189);
        for(var col=0;col<128;col+=64) { stone(col,0,2,64,198);stone(col+2,2,2,62,254); }
        if(family===5) stone(54,0,19,64,177);
      }
      if(family===1||family===3||school||family===15) {
        box(v%2?0:65,0,63,64,family===1||family===14?accent:0xb6b8b2);
        if(family===3) box(0,0,128,6,0x525a5c);
        if(family===15) box(0,53,128,6,0x54968e);
      }
      if(family===2||historic||cottage) {
        var row=family===2?5:12;
        for(var y=0;y<64;y+=row) {
          stone(0,y,128,1,219);
          for(var x=(y/row)%2*7;x<128;x+=family===2?14:32) stone(x,y,1,row,217);
        }
      }
      if(historic||family===10) {
        stone(0,0,128,6,215);stone(0,0,128,2,255);stone(0,4,128,1,187);
        for(var k=0;k<128;k+=64) {stone(k,0,5,64,254);stone(k+5,4,2,60,205);}
      }
      if(industrial) for(var l=0;l<128;l+=5) stone(l,0,1,64,217);
      if(ground) {
        stone(0,0,128,64,224); stone(0,54,128,10,166);
        if(market||family===9||tall||family===10||family===3) {
          box(0,0,128,64,0x35404a);
          windowBay(3,14,122,46,6,0x252f37,true);
          box(0,2,128,10,market?accent:0x626663);
          box(0,10,128,2,0xede5d0);
          return;
        }
      }
      for(var i=0;i<2;i++) {
        var left=64*i;
        var width=[34,38,33,42,36,39][v], height=[30,34,32,28,37,29][v], n=2+v%2;
        if(tall||family===9) {
          box(left,0,64,64,tall?0x324852:0x858f91);
          windowBay(left+1,tall?3:12,62,tall?56:33,2+v%3,frame,v===3);
          box(left,0,3,64,v%2?0x9ca6a6:0x404a4e);
          if(!tall)stone(left,47,64,15,235);
        } else if(works) {
          if(ground) {
            box(left+4,12,56,52,0x50585a);
            box(left+3,7,58,4,accent);
            for(var h=16;h<64;h+=5)box(left+7,h,50,3,0x848988);
            if(family===17)windowBay(left+7,17,50,8,4,frame,false);
          } else windowBay(left+2,10,60,17,4,frame,false);
        } else if(market) {
          box(left,2,64,9,accent);windowBay(left+1,19,62,21,3,frame,false);
        } else if(family===19) {
          for(var a=-12;a<=12;a++)box(left+32+a,17-Math.floor(Math.sqrt(144-a*a)),1,38,0x574744);
          windowBay(left+20,17,24,34,2,accent,true);
        } else {
          if(historic) { width=24+v%3*3;height=40; }
          if(school||family===15) {width=54;height=33;n=3+v%2;}
          if(villa||family===3) {width=i?48:32;height=i?46:37;}
          if(family===10) {width=30;height=39;}
          if(cottage) {width=28;height=32;}
          var x0=left+Math.floor((64-width)/2), y0=Math.floor((64-height)/2);
          if(flats&&i===1&&(family===0||family===1||family===5)) {
            box(left+4,10,56,41,0x687379);
            windowBay(left+6,12,52,33,4,frame,false);
            stone(left+3,45,58,11,214);
            box(left+3,45,58,2,0x49535a);
          } else {
            windowBay(x0,y0,width,height,n,frame,historic||school||v===2);
            if(historic) {stone(x0-4,y0-5,width+8,3,254);stone(x0-4,y0-2,width+8,2,177);}
            if(cottage) {
              box(x0-9,y0,7,height,v%2?0x5e493d:0x425e59);
              box(x0+width+2,y0,7,height,v%2?0x5e493d:0x425e59);
            }
            if(family===14)box(x0,y0+height+3,width,5,accents[(v+i+2)%6]);
          }
        }
      }
    }
    // Grocery signs have their own mip chains, after the 240 wall sheets.
    // Stroke paths keep lettering identical on phones without font downloads.
    var labels=['МАРКЕТ','LIDL','BILLA','KAUFLAND','ФАНТАСТИКО','T MARKET'];
    var layers=240+labels.length;
    function signs(data) {
      // Each pair of digits is an x,y point on a 4 by 6 grid.
      var letters={
        A:'062046 1434', B:'06003041423303 3344453606', C:'4130100105163645',
        D:'060020314244352606', E:'40000646 0333', F:'060040 0333', H:'0006 0343 4046',
        I:'1030 2026 1636', K:'0006 4004 2346', L:'000646', M:'0600234046',
        N:'06004640', O:'103041453616050110', P:'06003041423303', R:'06003041423303 2346',
        T:'0040 2026', U:'000516364540', Ф:'2026 110204153544423111', И:'0600 064046'
      };
      var latin={М:'M',А:'A',Р:'P',К:'K',Е:'E',Т:'T',Н:'H',С:'C',О:'O'};
      labels.forEach(function(text,index){
        var start=(240+index)*8192, scale=111/(text.length*6.6-2.6);
        function stroke(x0,y0,x1,y1) {
          var dx=x1-x0, dy=y1-y0;
          for(var y=Math.floor(Math.min(y0,y1)-6);y<=Math.ceil(Math.max(y0,y1)+6);y++)
            for(var x=Math.floor(Math.min(x0,x1)-4);x<=Math.ceil(Math.max(x0,x1)+4);x++) {
              var t=Math.min(1,Math.max(0,((x-x0)*dx+(y-y0)*dy)/(dx*dx+dy*dy)));
              var distance=Math.hypot((x-x0-t*dx)/scale,(y-y0-t*dy)/6);
              var value=Math.round(255*Math.max(0,Math.min(1,(.62-distance)*scale+.5)));
              var at=start+y*128+x;
              if(value>(data[at]>>>24))data[at]=value<<24;
            }
        }
        for(var i=0;i<text.length;i++) {
          if(text[i]===' ')continue;
          var x=8+i*6.6*scale;
          letters[latin[text[i]]||text[i]].split(' ').forEach(function(path){
            for(var p=2;p<path.length;p+=2)
              stroke(x+path[p-2]*scale,14+path[p-1]*6,x+path[p]*scale,14+path[p+1]*6);
          });
        }
      });
    }
    function sheets() {
      if(!pixels) {
        pixels=new Uint8Array(layers*8192*4);
        var data=new Uint32Array(pixels.buffer);
        for(var i=0;i<120;i++){paint(data,i,true);paint(data,i,false);}
        signs(data);
      }
      return pixels;
    }
    function upload(gl) {
      var tex=gl.createTexture(), target=gl.TEXTURE_2D_ARRAY;
      gl.bindTexture(target,tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
      gl.texStorage3D(target,8,gl.RGBA8,128,64,layers);
      gl.texSubImage3D(target,0,0,0,0,128,64,layers,gl.RGBA,gl.UNSIGNED_BYTE,sheets());
      gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
      gl.generateMipmap(target);
      gl.bindTexture(target,null);
      return tex;
    }
    return {upload:upload,sheets:sheets};
  })();
