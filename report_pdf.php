<?php
/** Small vector PDF renderer for the two hours statements. Coordinates use points from the top left. */
final class HoursPdf
{
    private const NAVY = '0.004 0.129 0.424';
    private const INK = '0.09 0.12 0.17';
    private const MUTED = '0.31 0.37 0.45';
    private const LINE = '0.82 0.85 0.89';
    private const PALE = '0.95 0.96 0.975';
    private const WHITE = '1 1 1';
    private $pages = [];
    private $page = -1;
    private $height = 842;
    private $image;
    private $stamp;
    private $manager;

    public function __construct(array $manager, DateTimeImmutable $now)
    {
        $this->manager = $manager;
        $this->stamp = 'Completed shifts only · ' . APP_TZ . ' · generated ' . $now->format('j M Y, H:i') . ' by MustrHQ';
    }

    private function raw(string $s): void
    {
        $this->pages[$this->page] .= $s . "\n";
    }

    private function begin(): void
    {
        $this->page++;
        $this->pages[$this->page] = '';
    }

    private function rect($x,$y,$w,$h,$colour,$outline=false): void
    {
        $this->raw(sprintf('%s %s 0.65 w %.2F %.2F %.2F %.2F re %s', $colour, $outline?'RG':'rg',
            $x,$this->height-$y-$h,$w,$h,$outline?'S':'f'));
    }

    private function rule($y,$x=26,$width=543,$colour=self::LINE,$size=0.55): void
    {
        $this->rect($x,$y,$width,$size,$colour);
    }

    private static function encode(string $text): string
    {
        $text = preg_replace('/\s+/u',' ',trim($text));
        $bytes = mb_convert_encoding($text,'Windows-1252','UTF-8');
        if (mb_convert_encoding($bytes,'UTF-8','Windows-1252') !== $text) {
            throw new UnexpectedValueException('Use Print / Save PDF to preserve all the characters in this report.');
        }
        return $bytes;
    }

    private static function width(string $s, bool $bold=false): float
    {
        // Helvetica metrics for core PDF fonts, measured in thousandths of an em.
        static $table;
        if (!$table) {
            $table = [
                array_combine(range(32,126),[278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,
                556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,
                667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,
                278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584]),
                array_combine(range(32,126),[278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,
                556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,
                722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,
                333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584])
            ];
        }
        $width=0;
        for ($i=0;$i<strlen($s);$i++) {
            $n=ord($s[$i]);
            $width += $table[(int)$bold][$n] ?? ([163=>556,183=>278,150=>556,215=>584][$n] ?? 900);
        }
        return $width/1000;
    }

    private function text($x,$y,$s,$size=10,$bold=false,$colour=self::INK,$right=false,$max=543): void
    {
        $str = self::encode((string)$s);
        if ($str==='') return;
        $width = self::width($str,$bold)*$size;
        $scale = min(1,$max/max(0.01,$width));
        if ($right) $x -= $width*$scale;
        $this->raw(sprintf('BT %s rg /F%d %.2F Tf %.3F Tz %.2F %.2F Td <%s> Tj ET',
            $colour,$bold?2:1,$size,$scale*100,$x,$this->height-$y,bin2hex($str)));
    }

    private function wrap(string $s,$width,$size): array
    {
        $lines=[];
        $s=self::encode($s);
        while (strlen($s)>0) {
            $n=0; $len=0; $space=0;
            while ($n<strlen($s)) {
                $len += self::width($s[$n])*$size;
                if ($len>$width) break;
                if ($s[$n]===' ') $space=$n;
                $n++;
            }
            if ($n<strlen($s) && $space) $n=$space;
            $n=max(1,$n);
            $lines[]=mb_convert_encoding(substr($s,0,$n),'UTF-8','Windows-1252');
            $s=ltrim(substr($s,$n));
        }
        return $lines;
    }

    private function logo(): void
    {
        // The bundled MustrHQ wordmark has two closed polygon paths.
        $svg=file_get_contents(__DIR__.'/assets/logo-primary.svg');
        preg_match_all('/<path [^>]* d="([^"]+)"/',$svg,$paths);
        foreach ($paths[1] as $index=>$path) {
            $this->raw(($index?self::INK:self::NAVY).' rg');
            preg_match_all('/([ML])([\d.]+) ([\d.]+)|Z/',$path,$commands,PREG_SET_ORDER);
            $points=[];
            foreach ($commands as $item) {
                $points[] = $item[0]==='Z' ? 'h' : sprintf('%.2F %.2F %s',
                    26+($item[2]-218)*0.052,$this->height-22-($item[3]-199)*0.052,strtolower($item[1]));
            }
            $this->raw(implode(' ',$points).' f*');
        }
    }

    private function heading(string $title,string $period): void
    {
        $this->begin();
        $this->logo();
        $this->text(26,66,$title,17,true,self::NAVY);
        $this->text(26,85,$period,10.5,false,self::MUTED);
        $this->rule(97,26,543,self::NAVY,1.6);
    }

    private function avatar(array $p): void
    {
        $photo=$p['photo'] ?? '';
        $file=__DIR__.'/uploads/'.basename($photo);
        if (function_exists('imagecreatefromstring') && preg_match('/^[a-z0-9_-]+\.(jpg|jpeg|png|webp)$/iD',$photo)
            && is_file($file) && !is_link($file) && filesize($file)<=2097152) {
            $dims=@getimagesize($file);
            if ($dims && $dims[0]*$dims[1]<=12000000) {
                $src=@imagecreatefromstring(file_get_contents($file));
                if ($src) {
                    $img=imagecreatetruecolor(120,120);
                    imagefill($img,0,0,imagecolorallocate($img,255,255,255));
                    $side=min($dims[0],$dims[1]);
                    imagecopyresampled($img,$src,0,0,intdiv($dims[0]-$side,2),intdiv($dims[1]-$side,2),120,120,$side,$side);
                    ob_start(); imagejpeg($img,null,90); $this->image=ob_get_clean();
                }
            }
        }
        $this->raw(sprintf('q 1 0 0 1 43 %d cm 16 0 m 16 8.84 8.84 16 0 16 c -8.84 16 -16 8.84 -16 0 c -16 -8.84 -8.84 -16 0 -16 c 8.84 -16 16 -8.84 16 0 c W n',$this->height-129));
        $this->raw($this->image?'32 0 0 32 -16 -16 cm /Photo Do Q':self::PALE.' rg -16 -16 32 32 re f Q');
        if (!$this->image) $this->text(34,133,name_initials($p['name']),10,true,self::NAVY,false,19);
    }

    private function card($x,$y,$label,$value,$hint,$accent=false): void
    {
        $this->rect($x,$y,267,63,$accent?self::NAVY:self::LINE,!$accent);
        $this->text($x+10,$y+16,$label,9,false,$accent?self::WHITE:self::MUTED);
        $this->text($x+10,$y+36,$value,14,true,$accent?self::WHITE:self::INK,false,246);
        $this->text($x+10,$y+53,$hint,9,false,$accent?self::WHITE:self::MUTED,false,246);
    }

    private function sign($x,$y,$width): void
    {
        if ($this->manager['enabled']) {
            $this->raw(self::NAVY.' RG 1.15 w 1 J 1 j');
            foreach ($this->manager['strokes'] as $line) {
                $path=[];
                foreach ($line as $i=>$pt) {
                    $path[]=sprintf('%.2F %.2F %s',$x+4+$pt[0]*0.25,$this->height-$y+34-$pt[1]*0.25,$i?'l':'m');
                }
                $this->raw(implode(' ',$path).' S');
            }
        }
        $this->rule($y,$x,$width,self::INK,0.8);
        $this->text($x,$y+13,'Manager signature'.($this->manager['name']!==''?' · '.$this->manager['name']:''),9,false,self::MUTED,false,$width);
    }

    private function staffHeader($y): int
    {
        $this->rect(26,$y,543,21,self::PALE);
        foreach ([[32,'Date'],[118,'Brand'],[269,'In'],[339,'Out'],[420,'Hours'],[434,'Notes']] as [$x,$label]) {
            $this->text($x,$y+14,$label,9,true,self::MUTED,$x===420);
        }
        return $y+21;
    }

    private function nextStaffPage(array $p,string $period,bool $table=true): int
    {
        $this->begin();
        $this->text(26,32,$p['name'].' · Hours statement',11,true,self::NAVY,false,330);
        $this->text(569,32,$period,9,false,self::MUTED,true,195);
        $this->rule(40,26,543,self::NAVY);
        return $table ? $this->staffHeader(48) : 53;
    }

    private function statement(array $p,string $period): void
    {
        $this->heading('Hours statement',$period);
        $this->avatar($p);
        $this->text(72,123,$p['name'],14.5,true,self::INK,false,490);
        $this->text(72,141,implode(' · ',array_filter([implode(', ',$p['roles']),report_amount($p['rate']).' per hour'])),10,false,self::MUTED,false,490);
        $this->card(26,157,'Hours worked',report_duration($p['seconds']),report_decimal($p['seconds']).' decimal');
        $this->card(302,157,'Shifts',$p['shifts'],'on '.$p['days'].($p['days']===1?' day':' days'));
        $this->card(26,228,'Average shift',report_duration($p['average']),'longest '.report_duration($p['longest']));
        $this->card(302,228,'Estimated gross pay',report_amount($p['gross']),'before deductions',true);
        $y=302;
        if ($notes=report_checks($p)) {
            $this->text(26,$y+9,'Review · '.implode(' · ',$notes),9,true,'0.58 0.26 0.03');
            $y+=18;
        }
        $y=$this->staffHeader($y);
        if (!$p['weeks']) {
            $this->text(32,$y+16,'No completed shifts for this period.',10,false,self::MUTED);
            $y+=26;
        }
        foreach ($p['weeks'] as $week=>$group) {
            $title='Week of '.(new DateTimeImmutable($week))->format('D j M');
            $heading=true;
            $rows=$group['rows'];
            foreach ($rows as $index=>$r) {
                $brand=$this->wrap($r['brand'],91,9);
                $notes=$this->wrap($r['notes'],129,8.6);
                $h=22+11*(max(1,count($brand),count($notes))-1);
                $last=$index===count($rows)-1;
                if ($y+$h+($last?22:0)+($heading?24:0)>795) {
                    $y=$this->nextStaffPage($p,$period);
                    $heading=true;
                }
                if ($heading) {
                    $this->text(32,$y+16,$title.($index?' (continued)':''),9.5,true,self::NAVY);
                    $y+=24;
                    $this->rule($y);
                    $heading=false;
                }
                $this->text(32,$y+14,(new DateTimeImmutable($r['date']))->format('D j M'),9.5);
                foreach ($brand as $n=>$line) $this->text(118,$y+14+11*$n,$line,9);
                $this->text(269,$y+14,$r['in'],9,false,self::INK,true,55);
                $this->text(339,$y+14,$r['out'],9,false,self::INK,true,66);
                $this->text(420,$y+14,report_duration($r['seconds']),9,false,self::INK,true,75);
                foreach ($notes as $n=>$line) $this->text(434,$y+14+11*$n,$line,8.6,false,self::MUTED);
                $y+=$h;
                $this->rule($y);
            }
            $this->rect(26,$y,543,22,'0.965 0.972 0.98');
            $this->text(32,$y+14,'Week total',9.5,true);
            $this->text(420,$y+14,report_duration($group['seconds']),9.5,true,self::INK,true,83);
            $y+=22;
        }
        if ($y+188>797) $y=$this->nextStaffPage($p,$period,false);
        $this->text(303,$y+20,'Total hours',10,false,self::MUTED);
        $this->text(566,$y+20,report_decimal($p['seconds']),10,true,self::INK,true);
        $this->text(303,$y+38,'× Hourly rate',10,false,self::MUTED);
        $this->text(566,$y+38,report_amount($p['rate']),10,true,self::INK,true);
        $this->rule($y+47,301,268,self::INK,1);
        $this->text(303,$y+64,'Estimated gross pay',10,true);
        $this->text(566,$y+64,report_amount($p['gross']),12,true,self::NAVY,true,130);
        $this->text(26,$y+78,'+1 means next day. Pay uses recorded seconds at the current rate. Decimal hours are rounded for display.',8.5,false,self::MUTED);
        $this->rule($y+124,26,260,self::INK,0.8);
        $this->text(26,$y+137,'Employee signature',9,false,self::MUTED);
        $this->sign(304,$y+124,265);
        $this->rule($y+168,26,543,self::INK,0.8);
        $this->text(26,$y+181,'Date',9,false,self::MUTED);
    }

    private function team(array $report): void
    {
        $people=$report['people'];
        $total=$report['totals'];
        $count=count($people);
        $step=min(24,max(15,(int) floor(476/max(1,$count))));
        $this->height=max(842,366+$count*$step);
        $this->heading('Team hours & pay',$report['period']);
        $this->card(26,110,'Hours worked',report_duration($total['seconds']),$count.' staff · '.$total['shifts'].' completed shifts');
        $this->card(302,110,'Estimated gross pay',report_amount($total['gross']),'before deductions',true);
        $y=186;
        $this->rect(26,$y,543,22,self::PALE);
        foreach ([[32,'Employee'],[205,'Shifts'],[244,'Days'],[328,'Hours'],[381,'Decimal'],[450,'Rate'],[562,'Gross pay']] as [$x,$label]) {
            $this->text($x,$y+14,$label,9,true,self::MUTED,$x!==32);
        }
        $y+=22;
        $size=$step<19?8.5:9.5;
        $same=array_count_values(array_column($people,'name'));
        foreach ($people as $p) {
            $at=$y+($step+$size*0.68)/2;
            $flags=($p['open']?' O':'').($p['invalid']?' I':'').($p['overlap']?' X':'').($p['unrated']?' R':'');
            $name=$p['name'].($same[$p['name']]>1?' #'.$p['id']:'');
            $this->text(32,$at,$name,$size,true,self::INK,false,$flags?106:135);
            if ($flags) $this->text(171,$at,$flags,8,true,'0.58 0.26 0.03',true,30);
            $this->text(205,$at,$p['shifts'],$size,false,self::INK,true,29);
            $this->text(244,$at,$p['days'],$size,false,self::INK,true,33);
            $this->text(328,$at,report_duration($p['seconds']),$size,false,self::INK,true,80);
            $this->text(381,$at,report_decimal($p['seconds']),$size,false,self::MUTED,true,47);
            $this->text(450,$at,report_amount($p['rate']),$size,false,self::INK,true,63);
            $this->text(562,$at,report_amount($p['gross']),$size,true,self::INK,true,105);
            $y+=$step;
            $this->rule($y);
        }
        $this->rect(26,$y,543,24,self::NAVY);
        $this->text(32,$y+16,'Team total',10,true,self::WHITE);
        $this->text(205,$y+16,$total['shifts'],9,true,self::WHITE,true,40);
        $this->text(328,$y+16,report_duration($total['seconds']),9,true,self::WHITE,true,86);
        $this->text(381,$y+16,report_decimal($total['seconds']),9,true,self::WHITE,true,49);
        $this->text(562,$y+16,report_amount($total['gross']),10.5,true,self::WHITE,true,128);
        $this->text(26,$y+39,'O  Open excluded ('.$total['open'].')  ·  I  Invalid excluded ('.$total['invalid'].')  ·  X  Overlaps included  ·  R  Zero rate',8.6,false,self::MUTED);
        $this->text(26,$y+53,'Based on clock-in date and recorded seconds at current rates. Check flagged entries before paying staff.',8.6,false,self::MUTED);
        $this->sign(26,$y+96,265);
        $this->rule($y+96,310,259,self::INK,0.8);
        $this->text(310,$y+109,'Date',9,false,self::MUTED);
    }

    public function render(array $report): string
    {
        if ($report['selected']) {
            $person = $report['people'][$report['selected']];
            $names = array_count_values(array_column($report['staff'],'name'));
            if ($names[$person['name']] > 1) $person['name'] .= ' #'.$person['id'];
            $this->statement($person,$report['period']);
        } else {
            $this->team($report);
        }
        $count=count($this->pages);
        $objects=[
            1=>'<< /Type /Catalog /Pages 2 0 R >>',
            2=>'',
            3=>'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
            4=>'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
        ];
        $resources='/Font << /F1 3 0 R /F2 4 0 R >>';
        if ($this->image) {
            $resources.=' /XObject << /Photo 5 0 R >>';
            $objects[5]='<< /Type /XObject /Subtype /Image /Width 120 /Height 120 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '
                .strlen($this->image)." >>\nstream\n".$this->image."\nendstream";
        }
        $kids=[];
        for ($n=0;$n<$count;$n++) {
            $this->page=$n;
            $this->rule($this->height-34);
            $this->text(26,$this->height-19,$this->stamp,8,false,self::MUTED,false,460);
            $this->text(569,$this->height-19,($n+1).' / '.$count,8,false,self::MUTED,true);
            $id=count($objects)+1;
            $kids[]=$id.' 0 R';
            $objects[$id]='<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 '.$this->height.'] /Resources << '.$resources.' >> /Contents '.($id+1).' 0 R >>';
            $bytes=$this->pages[$n];
            $objects[$id+1]='<< /Length '.strlen($bytes)." >>\nstream\n".$bytes."endstream";
        }
        $objects[2]='<< /Type /Pages /Count '.$count.' /Kids ['.implode(' ',$kids).'] >>';
        $pdf="%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
        $xref="0000000000 65535 f \n";
        foreach ($objects as $num=>$content) {
            $xref.=sprintf("%010d 00000 n \n",strlen($pdf));
            $pdf.=$num." 0 obj\n".$content."\nendobj\n";
        }
        $pos=strlen($pdf);
        $size=count($objects)+1;
        return $pdf."xref\n0 ".$size."\n".$xref."trailer\n<< /Root 1 0 R /Size ".$size." >>\nstartxref\n".$pos."\n%%EOF\n";
    }
}
