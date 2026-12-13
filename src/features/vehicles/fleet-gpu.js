  // Independent transparent overlay, with no camera or tiles of its own.
  // One instanced draw per changed batch. A sprite is uploaded only on first use.
  function createFleetBatch(canvas, lost) {
    const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:false,stencil:false});
    if(!gl)return null;
    canvas.addEventListener('webglcontextlost',lost,{once:true});
    const program=glProgram(gl,`#version 300 es
      in vec4 rect;
      in vec4 uv;
      in float opacity;
      uniform vec2 size;
      out vec2 tex;
      out float alpha;
      void main(){
        vec2 corner=vec2(gl_VertexID & 1,gl_VertexID >> 1);
        vec2 p=rect.xy+(corner-.5)*rect.zw;
        gl_Position=vec4((p/size*2.-1.)*vec2(1.,-1.),0.,1.);
        tex=uv.xy+corner*uv.zw;
        alpha=opacity;
      }`,`#version 300 es
      precision mediump float;
      uniform sampler2D atlas;
      in vec2 tex;
      in float alpha;
      out vec4 color;
      void main(){color=texture(atlas,tex)*alpha;}`,['rect','uv','opacity']);
    gl.useProgram(program);
    const size=gl.getUniformLocation(program,'size');
    gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    const edge=1024, buffer=gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    for(let i=0;i<3;i++){
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i,i===2?1:4,gl.FLOAT,false,36,i*16);
      gl.vertexAttribDivisor(i,1);
    }
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,edge,edge);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
    let x=0,y=0,row=0,generation=1,used=0,data=new Float32Array(9*256);
    function flush(){
      if(!used)return;
      gl.bufferData(gl.ARRAY_BUFFER,data.subarray(0,used),gl.DYNAMIC_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,used/9);
      used=0;
    }
    function upload(s){
      const {width:w,height:h}=s.image;
      if(w>edge||h>edge)throw Error('Label exceeds sprite atlas');
      if(x+w>edge){x=0;y+=row;row=0;}
      if(y+h>edge){flush();generation++;x=y=row=0;}
      gl.texSubImage2D(gl.TEXTURE_2D,0,x,y,gl.RGBA,gl.UNSIGNED_BYTE,s.image);
      s.generation=generation;s.u=x/edge;s.v=y/edge;
      x+=w;row=Math.max(row,h);
    }
    return {
      begin(w,h){
        gl.viewport(0,0,canvas.width,canvas.height);gl.uniform2f(size,w,h);
        gl.clear(gl.COLOR_BUFFER_BIT);
      },
      draw(s,x,y,alpha){
        if(s.generation!==generation)upload(s);
        if(used===data.length)flush();
        data[used++]=x;data[used++]=y;data[used++]=s.w;data[used++]=s.h;
        data[used++]=s.u;data[used++]=s.v;data[used++]=s.image.width/edge;data[used++]=s.image.height/edge;
        data[used++]=alpha;
      },
      flush
    };
  }
