#![allow(dead_code)]
use std::vec::Vec;
// Geometry/fold-length adapter only: integer callback arithmetic is not the
// actual extension field. The dimension theorem is independent of callback.
type EF = i128;
const EF_DIM: usize = 5;
struct Round { folding_factor:usize,num_queries:usize,ood_samples:usize,log_inv_rate:usize }
struct WhirConfig { round_parameters:Vec<Round>, final_queries:usize, starting_log_inv_rate:usize }
pub const ZK_MASK_COORDS: usize = 2;

pub const INPUT_MASK_ROWS: usize = ZK_MASK_COORDS * EF_DIM;

pub const ZK_MASK_CELLS: usize = 1 << 14;

pub struct ZkStage {
    pub width: usize,
    pub seeds: usize,
    pub main: usize,
    pub aux: usize,
    /// Entries of the previous stage's fold this oracle carries in its
    /// auxiliary block: the folded auxiliary block, then the folded seeds.
    pub carried: usize,
    pub domain_log: usize,
    pub queries: usize,
}

impl ZkStage {
    /// Uniform pad cells of this stage's auxiliary block after the row
    /// rounding (`aux` rows of `width`, less the mask coordinates and the
    /// carried entries): the cells that absorb the previous round's OOD
    /// answers.  Meaningless for the input stage (`carried == 0`).
    pub fn pad_cells(&self) -> usize {
        (self.aux * self.width).saturating_sub(ZK_MASK_COORDS * self.width + self.carried)
    }

    pub fn coefficients(&self) -> usize {
        self.seeds + self.main + self.aux
    }

    pub fn len(&self) -> usize {
        self.coefficients() * self.width
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    fn main_offset(&self) -> usize {
        self.seeds * self.width
    }

    fn aux_offset(&self) -> usize {
        (self.seeds + self.main) * self.width
    }

    fn main_len(&self) -> usize {
        self.main * self.width
    }

    fn aux_len(&self) -> usize {
        self.aux * self.width
    }

    fn main_vars(&self) -> usize {
        self.main_len().trailing_zeros() as usize
    }

    fn aux_vars(&self) -> usize {
        ceil_log2(self.aux_len())
    }

    /// Where the carried entries start in the auxiliary block of a folded
    /// oracle, after its own mask rows.
    fn carried_offset(&self) -> usize {
        ZK_MASK_COORDS * self.width
    }

    /// `log2` of the oracle's rate: `coefficients / 2^domain_log`.
    pub fn log_inv_rate(&self) -> f64 {
        self.domain_log as f64 - (self.coefficients() as f64).log2()
    }
}

pub fn region_cells(lsh: usize) -> usize {
    ZK_MASK_CELLS.min(1usize << (lsh - 1))
}

pub fn zk_seeds(queries: usize) -> usize {
    queries + 1
}

fn ceil_log2(n: usize) -> usize {
    n.next_power_of_two().trailing_zeros() as usize
}

pub(crate) fn zk_stages_unchecked(config: &WhirConfig, lsh: usize) -> Vec<ZkStage> {
    let n = config.round_parameters.len();
    assert!(n >= 2, "zk opening: the schedule commits no folded oracle");
    let mut stages: Vec<ZkStage> = Vec::with_capacity(n);
    let mut rem = lsh;
    for s in 0..n {
        let k = config.round_parameters[s].folding_factor;
        assert!(rem >= k, "zk opening: the schedule folds more variables than a stripe has");
        let width = 1usize << k;
        let queries =
            if s + 1 < n { config.round_parameters[s].num_queries } else { config.final_queries };
        let (aux, carried, rate) = match stages.last() {
            None => {
                assert!(
                    region_cells(lsh).is_multiple_of(width),
                    "zk opening: the mask region does not split into the input rows"
                );
                (INPUT_MASK_ROWS + region_cells(lsh) / width, 0, config.starting_log_inv_rate)
            }
            Some(prev) => {
                let carried = prev.aux + prev.seeds;
                let pad = config.round_parameters[s - 1].ood_samples.max(1);
                let mut aux = ZK_MASK_COORDS + (carried + pad).div_ceil(width);
                // ZK-OOD-SEEDS.md F1: an auxiliary block of `2^v` entries sums
                // (under `eq`) to one, like the main block, so the OOD answer
                // could not tell `(main + c, aux - c)` from `(main, aux)`.
                // One more row of uniform pad breaks the power of two.
                if (aux * width).is_power_of_two() {
                    aux += 1;
                }
                (aux, carried, config.round_parameters[s - 1].log_inv_rate)
            }
        };
        let stage = ZkStage {
            width,
            seeds: zk_seeds(queries),
            main: (1usize << rem) / width,
            aux,
            carried,
            domain_log: rem - k + rate,
            queries,
        };
        assert!(
            stage.coefficients() <= 1usize << stage.domain_log,
            "zk opening: stage {s} rows of {} coefficients exceed their 2^{} points",
            stage.coefficients(),
            stage.domain_log
        );
        stages.push(stage);
        rem -= k;
    }
    stages
}

fn fold_low_bits(table: &mut Vec<EF>, challenges: &[EF]) {
    for &r in challenges {
        let half = table.len() / 2;
        for i in 0..half {
            let (lo, hi) = (table[2 * i], table[2 * i + 1]);
            table[i] = lo + r * (hi - lo);
        }
        table.truncate(half);
    }
}

pub fn bits_per_query_johnson_at(log_inv_rate: f64, m: usize) -> f64 {
    log_inv_rate / 2.0 - (1.0 + 1.0 / (2.0 * m as f64)).log2()
}
fn main() {
 let cfg=WhirConfig { starting_log_inv_rate:6, final_queries:21, round_parameters:
  vec![Round{folding_factor:4,num_queries:47,ood_samples:2,log_inv_rate:9},
       Round{folding_factor:4,num_queries:29,ood_samples:2,log_inv_rate:11},
       Round{folding_factor:4,num_queries:23,ood_samples:2,log_inv_rate:13},
       Round{folding_factor:4,num_queries:21,ood_samples:2,log_inv_rate:13}] };
 let stages=zk_stages_unchecked(&cfg,21);
 for (i,s) in stages.iter().enumerate() {
  println!("G {} {} {} {} {} {} {} {} {}",i,s.width,s.seeds,s.main,s.aux,s.carried,s.domain_log,s.queries,s.coefficients());
  let mut msg:Vec<EF>=(0..s.len()).map(|i|(i%97) as EF).collect();
  for j in 1..=4 {fold_low_bits(&mut msg,&[j as EF]); println!("L {} {} {}",i,j,msg.len());}
 }
 let s=&stages[2];
 let rate=s.log_inv_rate();let per=bits_per_query_johnson_at(rate,1);
 println!("Q {:.17} {:.17} {:.17} {:.17}",rate,per,per*s.queries as f64,
     2f64.powi(s.domain_log as i32)*2f64.powf(-rate));
}
